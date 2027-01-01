// Core post DOM helpers live in dom-shared.js (loaded before content.js).
function xShotFooterTop(article, mediaBottom, scrollY, captureTop) {
  const actionTops = Array.from(article?.querySelectorAll('[data-testid="reply"]') || [])
    .map((button) => button.closest('[role="group"]'))
    .filter(Boolean)
    .map((group) => group.getBoundingClientRect().top + scrollY - captureTop)
    .filter((top) => Number.isFinite(top) && top >= mediaBottom);
  return actionTops.length ? Math.max(...actionTops) : mediaBottom;
}

function xShotVideoMediaSources(article, expandedMedia) {
  const mainStatusId = article && getStatusId(article);
  const preserve = { photoImages: [], preservePostLayout: true };
  if (article?.querySelectorAll('[data-testid="tweetText"]').length > 1 ||
      (mainStatusId && Array.from(article.querySelectorAll('a[href*="/status/"]')).some((link) => {
        const linkedId = link.getAttribute('href')?.match(/\/status\/(\d+)/)?.[1];
        return linkedId && linkedId !== mainStatusId;
      }))) return preserve;

  const isMainPhoto = (element) => {
    if (element.closest('[data-testid="quoteTweet"]')) return false;
    const mediaLink = element.closest('a[href*="/status/"]') || element.querySelector?.('a[href*="/status/"]');
    return mainStatusId && mediaLink?.getAttribute('href')?.match(/\/status\/(\d+)/)?.[1] === mainStatusId;
  };
  const galleries = expandedMedia.filter(({ gallery }) => article?.contains(gallery));
  const directPhotos = xShotPostMediaElements(article, 'a[href*="/photo/"] img, img[src*="pbs.twimg.com/media"]');
  if (galleries.some(({ original }) => !isMainPhoto(original)) ||
      directPhotos.some((image) => !isMainPhoto(image))) return preserve;
  const galleryPhotos = galleries.flatMap(({ gallery }) => Array.from(gallery.querySelectorAll('img')));
  return { photoImages: galleryPhotos.length ? galleryPhotos : directPhotos, preservePostLayout: false };
}

function xShotHideProfilePreviews(root, hiddenTransient) {
  let changed = false;
  const previews = root.querySelectorAll('[data-testid*="hovercard" i], [role="tooltip"]');
  for (const preview of previews) {
    const testId = preview.getAttribute("data-testid")?.toLowerCase() || "";
    if (!testId.includes("hovercard") && preview.getAttribute("role") !== "tooltip") continue;
    if (preview.classList.contains("x-shot-transient-hidden")) continue;
    preview.classList.add("x-shot-transient-hidden");
    hiddenTransient.push(preview);
    changed = true;
  }
  return changed;
}

function xShotVideoGeometryChanged(expected, current) {
  if (!expected || !current) return true;
  if (expected.viewportWidth !== current.viewportWidth || expected.viewportHeight !== current.viewportHeight) return true;
  return ["left", "top", "width", "height"].some((key) =>
    !Number.isFinite(expected[key]) || !Number.isFinite(current[key]) || Math.abs(expected[key] - current[key]) > 1
  );
}

function xShotPrepareVideo(video, stillOnly) {
  const snapshot = {
    video, muted: video.muted, volume: video.volume,
    time: video.currentTime, paused: video.paused, loop: video.loop
  };
  video.pause();
  if (!stillOnly) video.muted = true;
  return snapshot;
}

function xShotRestoreVideo({ video, muted, volume, time, paused, loop }) {
  video.pause();
  video.muted = muted;
  video.volume = volume;
  video.loop = loop;
  if (Number.isFinite(time) && video.currentTime !== time) {
    try { video.currentTime = time; } catch { /* Some live sources cannot seek. */ }
  }
  if (!paused && video.isConnected) {
    try { Promise.resolve(video.play()).catch(() => {}); } catch { /* Autoplay policy. */ }
  }
}

(() => {
  if (globalThis.__xShotLoaded) return;
  globalThis.__xShotLoaded = true;
  const runtime = (globalThis.browser ?? chrome).runtime;

  const ARTICLE_SELECTOR = "article";
  const PRIMARY_SELECTOR = '[data-testid="primaryColumn"]';
  const POST_HIT_SURFACE = '[data-testid="cellInnerDiv"], [role="link"][data-href], .px-horizontal.py-vertical';
  const POST_NOTICE_ACTION = 'button, a[href], [role="button"], [role="link"]';
  const POST_NOTICE_STATUS = '[role="status"]';
  const PILL_LABEL = '[data-testid="pillLabel"]';
  const POST_NOTICE_SELECTOR = `${POST_NOTICE_ACTION}, ${POST_NOTICE_STATUS}, ${PILL_LABEL}`;
  const NEW_POST_LABELS = [
    /有新(?:的)?帖(?:子|文)|(?:查看|显示|顯示|加载|載入)\s*(?:[\d,]+\s*[条條则則]?\s*)?新帖(?:子|文)/,
    /(?:show|see)\s+(?:[\d,]+\s+)?new (?:posts?|tweets?)|show\s+[\d,]+\s+posts?|new posts? (?:are )?available/i,
    /新しい(?:ポスト|投稿)|nuevas publicaciones|nouve(?:aux|lles)\s+(?:posts?|publications)|neue\s+(?:beiträge|posts)/i,
    /새\s*(?:게시물|포스트)/
  ];
  const state = {
    selecting: false,
    selectionNotice: null,
    captureOptions: null,
    backgroundJobs: new Map(),
    bgEscapeBound: false,
    pendingClipboard: null,
    pointer: null,
    hoverBox: null,
    selectionObserver: null,
    selectionFrame: 0,
    multiSelect: false,
    shiftTap: false,
    picks: new Map(),
    selectedArticles: [],
    expandedMedia: [],
    originalMediaScrolls: [],
    hiddenTransient: [],
    newPostsObserver: null,
    videos: [],
    recordingVideo: null,
    recordingGeometry: null,
    calibrationMarkers: [],
    unmuteTimer: null,
    job: null,
    originalScroll: null,
    toastTimer: null,
    toastRemaining: 0,
    toastStartedAt: 0,
    toastPaused: false,
    toastSwipe: null,
    toastGlobalsBound: false
  };

  runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (message?.type === "X_SHOT_ENTER") {
      enterSelection(message);
      sendResponse({ ok: true });
      return;
    }
    if (message?.type === "X_SHOT_READ_PHOTO_SOURCES") {
      const background = state.backgroundJobs.get(message.jobId);
      const images = background && !background.cancelled
        ? xShotReadPhotoSources(background.articles, message.postId) : [];
      sendResponse({ ok: true, images });
      return;
    }
    if (message?.type === "X_SHOT_READ_WORK_POST") {
      readWorkPosts(message.postId, message.includeParents, {
        workPostId: message.postId, photoSources: message.photoSources,
        hideMetrics: Boolean(message.hideMetrics), galleryLayout: message.galleryLayout
      }).then(
        (posts) => sendResponse({ ok: true, posts }),
        (error) => sendResponse({ ok: false, error: error.message }));
      return true;
    }
    if (message?.type === "X_SHOT_BACKGROUND_PNG_PART") {
      receiveBackgroundPng(message).then(sendResponse,
        (error) => sendResponse({ ok: false, error: error.message }));
      return true;
    }
    if (message?.type === "X_SHOT_DOWNLOAD") {
      triggerPageDownload(message).then(sendResponse,
        (error) => sendResponse({ ok: false, error: error.message }));
      return true;
    }
    const job = state.job;
    if (message?.jobId) {
      if (!job || job.id !== message.jobId || job.controller.signal.aborted) {
        sendResponse({ ok: false, error: "截图任务已结束" });
        return;
      }
      const signal = job.controller.signal;
      const dispatch = async () => {
        switch (message.type) {
          case "X_SHOT_PREPARE": return prepareCapture(message.selection, Boolean(message.stillOnly), signal);
          case "X_SHOT_SCROLL": return scrollAndSettle(message.y, signal);
          case "X_SHOT_VERIFY": return verifyPosition(message.position);
          case "X_SHOT_COPY": return copyImageToClipboard(message.dataUrl, job);
          case "X_SHOT_VIDEO_POSITION": return positionVideo(message.capture, signal);
          case "X_SHOT_VIDEO_PLAY": return playVideo(signal);
          case "X_SHOT_VIDEO_MARKERS": return readCalibrationMarkers();
          case "X_SHOT_VIDEO_READY": return readyVideo(signal);
          case "X_SHOT_VIDEO_WAIT": return waitForVideoEnd(message.maxDurationMs, signal);
          case "X_SHOT_VIDEO_STOP": state.recordingVideo?.pause(); break;
          case "X_SHOT_RESTORE": restorePage(job); break;
          default: throw new Error("未知的截图请求");
        }
        return { ok: true };
      };
      dispatch().then(sendResponse, (error) => sendResponse({ ok: false, error: error.message }));
      return true;
    }
    if (message?.type === "X_SHOT_NOTICE") {
      if (message.deferredJobId && state.pendingClipboard?.jobId === message.deferredJobId) {
        showPendingCopy(message.text);
      } else {
        showToast(message.text, message.kind);
      }
      sendResponse({ ok: true });
    }
  });

  function enterSelection(options) {
    if (state.job) return;
    if (state.selecting) {
      exitSelection();
      return;
    }
    state.selecting = true;
    state.captureOptions = options;
    document.documentElement.classList.add("x-shot-selecting");
    state.hoverBox = makeSelectionBox("x-shot-hover-box");
    state.selectionObserver = new MutationObserver(scheduleSelectionPaint);
    state.selectionObserver.observe(document.body, { childList: true, subtree: true, attributes: true,
      attributeFilter: ["style", "class", "href", "data-href", "hidden"] });
    window.addEventListener("scroll", scheduleSelectionPaint, true);
    window.addEventListener("resize", scheduleSelectionPaint);
    window.addEventListener("pagehide", exitSelection);
    window.addEventListener("blur", resetShiftTap);
    document.addEventListener("mouseleave", onMouseLeave);
    document.addEventListener("mousemove", onMouseMove, true);
    document.addEventListener("pointerdown", resetShiftTap, true);
    document.addEventListener("click", onClick, true);
    document.addEventListener("keydown", onKeyDown, true);
    document.addEventListener("keyup", onKeyUp, true);
    showSelectionHint();
  }

  function exitSelection() {
    clearPageWarmup();
    state.selecting = false;
    state.selectionNotice = null;
    state.selectionObserver.disconnect();
    cancelAnimationFrame(state.selectionFrame);
    state.selectionFrame = 0;
    state.pointer = null;
    state.hoverBox.remove();
    clearPicks();
    state.multiSelect = false;
    resetShiftTap();
    window.removeEventListener("scroll", scheduleSelectionPaint, true);
    window.removeEventListener("resize", scheduleSelectionPaint);
    window.removeEventListener("pagehide", exitSelection);
    window.removeEventListener("blur", resetShiftTap);
    document.removeEventListener("mouseleave", onMouseLeave);
    hideToast(document.getElementById("x-shot-toast"));
    document.documentElement.classList.remove("x-shot-selecting");
    document.removeEventListener("mousemove", onMouseMove, true);
    document.removeEventListener("pointerdown", resetShiftTap, true);
    document.removeEventListener("click", onClick, true);
    document.removeEventListener("keydown", onKeyDown, true);
    document.removeEventListener("keyup", onKeyUp, true);
  }

  function clearPicks() {
    for (const pick of state.picks.values()) pick.box.remove();
    state.picks.clear();
  }

  function toggleBackgroundMode() {
    if (typeof xShotReadPost !== "function") return;
    clearPageWarmup();
    state.captureOptions = { ...state.captureOptions, backgroundPng: !state.captureOptions?.backgroundPng };
    showSelectionHint();
  }

  function cycleOutputAction() {
    const order = ["copy", "both", "download"];
    const current = order.includes(state.captureOptions?.outputAction) ? state.captureOptions.outputAction : "copy";
    state.captureOptions = { ...state.captureOptions, outputAction: order[(order.indexOf(current) + 1) % order.length] };
    showSelectionHint();
  }

  function toggleHideMetrics() {
    state.captureOptions = { ...state.captureOptions, hideMetrics: !state.captureOptions?.hideMetrics };
    showSelectionHint();
  }

  function toggleCardPadding() {
    state.captureOptions = { ...state.captureOptions, cardPadding: !state.captureOptions?.cardPadding };
    showSelectionHint();
  }

  function toggleMultiSelect() {
    clearPageWarmup();
    state.multiSelect = !state.multiSelect;
    if (!state.multiSelect) clearPicks();
    showSelectionHint();
  }

  function confirmMultiSelect(forceDownload = false) {
    if (!state.multiSelect || !state.picks.size) return;
    refreshPicks();
    const targets = Array.from(state.picks.values(), (pick) => pick.article);
    if (targets.some((article) => !article)) {
      showToast("所选帖子已离开页面，请滚回原帖或按 Esc 重新选择", "selection");
      return;
    }
    targets.sort((a, b) => a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1);
    state.selectedArticles = targets;
    startCapture({ ids: targets.map(getStatusId), multi: true }, { forceDownload });
  }

  function makeHudChip(label, kbd, { active = false, className = "", onClick: handler } = {}) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = ["x-shot-hud-chip", active ? "is-active" : "", className].filter(Boolean).join(" ");
    const labelEl = document.createElement("span");
    labelEl.textContent = label;
    btn.appendChild(labelEl);
    if (kbd) {
      const keyEl = document.createElement("span");
      keyEl.className = "x-shot-hud-kbd";
      keyEl.textContent = kbd;
      btn.appendChild(keyEl);
    }
    if (handler) {
      btn.addEventListener("click", (event) => {
        event.preventDefault();
        event.stopPropagation();
        handler(event);
      });
    }
    return btn;
  }

  function showSelectionHint() {
    const opts = state.captureOptions || {};
    const output = opts.outputAction;
    const outputLabel = output === "download" ? "仅下载" : output === "both" ? "复制+下载" : "仅复制";
    const modeLabel = opts.backgroundPng ? "后台 PNG" : "原样截图";
    const leadText = state.multiSelect ? `多选模式 · 已选 ${state.picks.size} 条` : "单选模式";

    const hud = document.createElement("div");
    hud.className = "x-shot-hud";
    const modeEl = document.createElement("span");
    modeEl.className = "x-shot-hud-mode";
    modeEl.textContent = leadText;
    hud.appendChild(modeEl);

    if (typeof xShotReadPost === "function") {
      hud.appendChild(makeHudChip(modeLabel, "B", { active: Boolean(opts.backgroundPng), onClick: toggleBackgroundMode }));
    } else {
      hud.appendChild(makeHudChip(modeLabel, "", { active: false }));
    }
    hud.appendChild(makeHudChip(outputLabel, "D", { active: output === "both" || output === "download", onClick: cycleOutputAction }));
    hud.appendChild(makeHudChip("隐藏互动", "M", { active: Boolean(opts.hideMetrics), onClick: toggleHideMetrics }));
    hud.appendChild(makeHudChip("留白圆角", "P", { active: Boolean(opts.cardPadding), onClick: toggleCardPadding }));
    hud.appendChild(makeHudChip(state.multiSelect ? "切单选" : "多选", "Shift", {
      active: state.multiSelect,
      onClick: toggleMultiSelect
    }));
    if (state.multiSelect && state.picks.size > 0) {
      hud.appendChild(makeHudChip(`截取 ${state.picks.size} 条`, "Enter", {
        className: "x-shot-hud-confirm",
        onClick: (event) => confirmMultiSelect(Boolean(event.altKey))
      }));
    }
    if (!state.multiSelect && opts.recordMp4) {
      const mp4Tag = document.createElement("span");
      mp4Tag.className = "x-shot-hud-kbd";
      mp4Tag.textContent = "视频录 MP4";
      hud.appendChild(mp4Tag);
    }
    hud.appendChild(makeHudChip("取消", "Esc", {
      className: "x-shot-hud-cancel",
      onClick: () => {
        exitSelection();
        showToast("已取消", "info");
      }
    }));

    if (state.selectionNotice) hud.appendChild(state.selectionNotice);
    showToast(hud, "selection", { copyJob: state.selectionNotice?.dataset.copyJob });
  }

  function postColumn(article) {
    return article?.closest(PRIMARY_SELECTOR) || document.querySelector(PRIMARY_SELECTOR) ||
      article?.closest("main") || document.querySelector("main") || document;
  }

  function postSelectionRect(article) {
    const box = xShotPostBox(article);
    const rect = box.getBoundingClientRect();
    const [composer] = xShotReplyComposers(article, box);
    let composerRect = composer?.getBoundingClientRect();
    if (composer && !composerRect.height) {
      // A display:contents wrapper has no box, but its reply controls still occupy space.
      const contents = document.createRange();
      contents.selectNodeContents(composer);
      composerRect = contents.getBoundingClientRect();
    }
    if (composerRect?.height && composerRect.top > rect.top && composerRect.top < rect.bottom) {
      return new DOMRect(rect.left, rect.top, rect.width, composerRect.top - rect.top);
    }
    return rect;
  }

  function isSelectablePost(article) {
    if (!article || article.parentElement?.closest(ARTICLE_SELECTOR) ||
        !postColumn(article).contains(article) || !isVisible(article)) return false;
    return article.matches('[data-testid="tweet"]') ||
      Boolean(article.querySelector('[data-post-avatar="true"]') || getStatusId(article));
  }

  function selectablePosts(root) {
    return Array.from(root.querySelectorAll(ARTICLE_SELECTOR)).filter(isSelectablePost);
  }

  function createPostFinder(articles) {
    const firstById = new Map();
    const remaining = articles.values();
    return (id) => {
      while (!firstById.has(id)) {
        const { value: article, done } = remaining.next();
        if (done) return undefined;
        const candidateId = getStatusId(article);
        if (candidateId && !firstById.has(candidateId)) firstById.set(candidateId, article);
      }
      return firstById.get(id);
    };
  }

  function articleAtPoint(x, y) {
    const target = document.elementFromPoint(x, y);
    let article = target?.closest(ARTICLE_SELECTOR) ||
      target?.closest(POST_HIT_SURFACE)?.querySelector(ARTICLE_SELECTOR);
    let outer = article?.parentElement?.closest(ARTICLE_SELECTOR);
    while (outer) {
      article = outer;
      outer = article.parentElement?.closest(ARTICLE_SELECTOR);
    }
    if (!isSelectablePost(article)) return null;
    const rect = postSelectionRect(article);
    return x >= rect.left && x < rect.right && y >= rect.top && y < rect.bottom ? article : null;
  }

  function makeSelectionBox(className) {
    const box = document.createElement("div");
    box.className = "x-shot-selection-box " + className;
    box.setAttribute("aria-hidden", "true");
    box.hidden = true;
    document.documentElement.append(box);
    return box;
  }

  function positionBox(box, article) {
    box.hidden = !article;
    if (!article) return;
    const rect = postSelectionRect(article);
    Object.assign(box.style, { left: rect.left + "px", top: rect.top + "px",
      width: rect.width + "px", height: rect.height + "px" });
  }

  function refreshPicks() {
    let findPost;
    let picksWithNewLinks;
    for (const [key, pick] of state.picks) {
      const mounted = pick.article?.isConnected && isSelectablePost(pick.article);
      const postId = mounted ? getStatusId(pick.article) : null;
      if (!mounted || (typeof key === "string" && postId !== key)) {
        pick.article = typeof key === "string"
          ? (findPost ??= createPostFinder(selectablePosts(document)))(key) : null;
      } else if (typeof key !== "string" && postId) {
        (picksWithNewLinks ??= []).push([key, postId, pick]);
      }
      positionBox(pick.box, pick.article);
    }
    if (!picksWithNewLinks) return;

    // Move provisional DOM keys once their permalinks have arrived.
    const previousCount = state.picks.size;
    for (const [key, postId, pick] of picksWithNewLinks) {
      state.picks.delete(key);
      const existing = state.picks.get(postId);
      if (!existing) {
        state.picks.set(postId, pick);
        continue;
      }
      pick.box.remove();
      if (!existing.article?.isConnected) {
        existing.article = pick.article;
        positionBox(existing.box, existing.article);
      }
    }
    if (state.picks.size !== previousCount) showSelectionHint();
    updatePickOrderBadges();
  }

  function updatePickOrderBadges() {
    const connected = [];
    for (const pick of state.picks.values()) {
      if (pick.article?.isConnected) {
        connected.push(pick);
      } else if (pick.box.dataset) {
        delete pick.box.dataset.order;
      }
    }
    connected.sort((a, b) => a.article.compareDocumentPosition(b.article) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1);
    connected.forEach((pick, index) => {
      pick.box.dataset.order = String(index + 1);
    });
  }

  function clearPageWarmup() {
    const warm = state.pageWarmup;
    if (!warm) return;
    clearTimeout(warm.timer);
    warm.read?.controller.abort();
    state.pageWarmup = null;
  }

  function schedulePageWarmup(article) {
    if (!state.captureOptions?.backgroundPng || state.multiSelect || state.backgroundJobs.size ||
        typeof xShotPreparePageImages !== "function") article = null;
    if (state.pageWarmup?.article === article) return;
    clearPageWarmup();
    if (!article) return;
    const warm = { article };
    state.pageWarmup = warm;
    warm.timer = setTimeout(() => {
      if (!article.isConnected || document.hidden || state.pageWarmup !== warm) return;
      warm.read = xShotPreparePageImages(article);
      warm.timer = setTimeout(clearPageWarmup, 15000);
    }, 100);
  }

  function scheduleSelectionPaint() {
    if (!state.selecting || state.selectionFrame) return;
    state.selectionFrame = requestAnimationFrame(() => {
      state.selectionFrame = 0;
      refreshPicks();
      const article = state.pointer && articleAtPoint(state.pointer.x, state.pointer.y);
      positionBox(state.hoverBox, article);
      schedulePageWarmup(article);
    });
  }

  function onMouseMove(event) {
    if (event.target?.closest?.("#x-shot-toast")) {
      state.pointer = null;
      scheduleSelectionPaint();
      return;
    }
    state.pointer = { x: event.clientX, y: event.clientY };
    scheduleSelectionPaint();
  }

  function onMouseLeave() {
    state.pointer = null;
    scheduleSelectionPaint();
  }

  function resetShiftTap() {
    state.shiftTap = false;
  }

  function onKeyUp(event) {
    if (event.key !== "Shift") return;
    const wasTap = state.shiftTap;
    resetShiftTap();
    if (!wasTap || event.shiftKey || event.altKey || event.ctrlKey || event.metaKey) return;

    event.preventDefault();
    event.stopImmediatePropagation();
    toggleMultiSelect();
  }

  function onKeyDown(event) {
    if (state.selecting) {
      if (event.key === "Shift") {
        // Toggle on release only after a standalone press, outside shortcut chords.
        if (!event.repeat) state.shiftTap = !event.altKey && !event.ctrlKey && !event.metaKey;
        return;
      }
      resetShiftTap();
      if (!event.repeat && !event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey) {
        const lower = event.key.toLowerCase();
        if (lower === "b" && typeof xShotReadPost === "function") {
          event.preventDefault();
          event.stopImmediatePropagation();
          toggleBackgroundMode();
          return;
        }
        if (lower === "d") {
          event.preventDefault();
          event.stopImmediatePropagation();
          cycleOutputAction();
          return;
        }
        if (lower === "m") {
          event.preventDefault();
          event.stopImmediatePropagation();
          toggleHideMetrics();
          return;
        }
        if (lower === "p") {
          event.preventDefault();
          event.stopImmediatePropagation();
          toggleCardPadding();
          return;
        }
      }
    }
    if (event.key === "Enter" && state.multiSelect) {
      event.preventDefault();
      event.stopImmediatePropagation();
      if (!state.picks.size || event.repeat) return;
      confirmMultiSelect(Boolean(event.altKey));
      return;
    }
    if (event.key !== "Escape") return;
    event.preventDefault();
    if (state.job) cancelPageJob();
    else exitSelection();
    showToast("已取消", "info");
  }

  function onClick(event) {
    if (event.target?.closest?.("#x-shot-toast")) return;
    const article = articleAtPoint(event.clientX, event.clientY);
    if (!article) return;
    event.preventDefault();
    event.stopImmediatePropagation();

    if (state.multiSelect) {
      refreshPicks();
      const key = getStatusId(article) || article;
      let existingEntry = state.picks.has(key) ? [key, state.picks.get(key)] : null;
      if (!existingEntry) {
        existingEntry = Array.from(state.picks.entries()).find(([, entry]) => entry.article === article) || null;
      }
      if (existingEntry) {
        const [existingKey, pick] = existingEntry;
        pick.box.remove();
        state.picks.delete(existingKey);
      } else {
        const box = makeSelectionBox("x-shot-picked-box");
        positionBox(box, article);
        state.picks.set(key, { article, box });
      }
      updatePickOrderBadges();
      showSelectionHint();
      return;
    }
    startCapture(describeSelection(article), { forceDownload: event.altKey });
  }

  function buildFilenameHint(selection, primaryArticle) {
    if (!primaryArticle) return null;
    const id = selection.selectedId || getStatusId(primaryArticle) || "";
    const handleLink = primaryArticle.querySelector?.('[data-testid="User-Name"] a[href^="/"], a[href*="/status/"]');
    const match = handleLink?.getAttribute("href")?.match(/^\/([\w]{1,15})(?:\/status\/\d+)?/);
    return { handle: match?.[1] || "", id };
  }

  function startOriginalCapture(configuredSelection, needsVideoRecording = false) {
    if (state.selecting) exitSelection();
    showToast(needsVideoRecording ? "正在准备 MP4 录制…" : "正在准备原样截图…", "progress");
    const job = { id: crypto.randomUUID(), controller: new AbortController(), selection: configuredSelection };
    state.job = job;
    document.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("pagehide", cancelPageJob);
    job.heartbeat = setInterval(async () => {
      if (job.checking) return;
      job.checking = true;
      const deadline = setTimeout(() => restorePage(job), 10000);
      try {
        const result = await runtime.sendMessage({ type: "X_SHOT_ALIVE", jobId: job.id });
        if (!result?.alive) restorePage(job);
      } catch { restorePage(job); }
      finally { clearTimeout(deadline); job.checking = false; }
    }, 5000);
    document.addEventListener("visibilitychange", onVisibilityChange);
    const failed = (reason) => {
      if (job.cancelled) return;
      if (state.pendingClipboard?.jobId === job.id) showPendingCopy(`下载失败：${reason}`);
      else showToast(`截图失败：${reason}`, "error");
    };
    runtime.sendMessage({ type: "X_SHOT_SELECTION", jobId: job.id, selection: configuredSelection })
      .then((result) => {
        if (!result?.ok) failed(result?.error || "后台没有返回结果");
      })
      .catch((error) => failed(error?.message || String(error)))
      .finally(() => restorePage(job));
  }

  function startCapture(selection, { forceDownload = false } = {}) {
    const rawAction = state.captureOptions?.outputAction || "copy";
    const outputAction = forceDownload && rawAction === "copy" ? "both" : rawAction;
    const filenameHint = buildFilenameHint(selection, state.selectedArticles.at(-1));
    const configuredSelection = {
      ...selection,
      outputAction,
      galleryLayout: state.captureOptions?.galleryLayout,
      hideMetrics: Boolean(state.captureOptions?.hideMetrics),
      cardPadding: Boolean(state.captureOptions?.cardPadding),
      exportScale: state.captureOptions?.exportScale || "auto",
      downloadFormat: state.captureOptions?.downloadFormat || "png",
      filenameTimestamp: Boolean(state.captureOptions?.filenameTimestamp),
      ...(filenameHint ? { filenameHint } : {})
    };
    const needsVideoRecording = state.captureOptions?.recordMp4 && !configuredSelection.multi &&
      xShotPostMediaElements(state.selectedArticles.at(-1),
        'video, [data-testid="videoPlayer"], [data-testid="videoComponent"], [data-slot="post-video"], a[href*="/video/"]').length > 0;
    if (state.captureOptions?.backgroundPng && !needsVideoRecording) {
      startBackgroundCapture(configuredSelection);
      return;
    }
    startOriginalCapture(configuredSelection, needsVideoRecording);
  }

  function snapshotPosts(articles, selection) {
    const posts = xShotReadPosts(articles, { hideMetrics: Boolean(selection.hideMetrics), galleryLayout: selection.galleryLayout });
    // Complete DOM snapshots already include the image bytes. Keep fallback data
    // whenever merging a work-tab result could require the simplified renderer.
    if (!selection.multi && posts[0]?.reply) return posts;
    for (const post of posts) {
      if (!post.render?.root) return posts;
      for (let card = post; card; card = card.quote) {
        if (card.needsLoad) return posts;
      }
    }
    for (const post of posts) {
      for (let card = post; card; card = card.quote) {
        if (card.avatar?.startsWith("data:")) card.avatar = "";
        card.images = card.images.filter(({ src }) => !src.startsWith("data:"));
      }
    }
    return posts;
  }

  function onBackgroundKeyDown(event) {
    if (event.key !== "Escape" || state.selecting || state.job || !state.backgroundJobs.size) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    const activeIds = Array.from(state.backgroundJobs.keys());
    for (const job of state.backgroundJobs.values()) {
      job.cancelled = true;
      job.pageRead?.abort();
      job.clipboard?.reject?.(new Error("已取消"));
      if (state.pendingClipboard?.jobId === job.id) clearPendingClipboard();
    }
    if (activeIds.length) {
      runtime.sendMessage({ type: "X_SHOT_CANCEL", jobId: activeIds[0], cancelQueued: true }).catch(() => {});
      for (let i = 1; i < activeIds.length; i++) {
        runtime.sendMessage({ type: "X_SHOT_CANCEL", jobId: activeIds[i] }).catch(() => {});
      }
    }
    hideToast(document.getElementById("x-shot-toast"));
    showToast("已取消", "info");
  }

  function bindBackgroundEscape() {
    if (state.bgEscapeBound) return;
    state.bgEscapeBound = true;
    document.addEventListener("keydown", onBackgroundKeyDown, true);
  }

  function unbindBackgroundEscapeIfIdle() {
    if (!state.bgEscapeBound || state.backgroundJobs.size) return;
    state.bgEscapeBound = false;
    document.removeEventListener("keydown", onBackgroundKeyDown, true);
  }

  const nowMs = () => (typeof globalThis.performance?.now === "function" ? globalThis.performance.now() : Date.now());
  const roundMs = (ms) => Math.round(Math.max(0, ms) * 10) / 10;

  async function startBackgroundCapture(selection) {
    const articles = state.selectedArticles.slice();
    state.selectedArticles = [];
    const warm = state.pageWarmup;
    const canReadImages = !selection.multi && articles.length === 1 && !state.backgroundJobs.size;
    const preloaded = canReadImages && warm?.article === articles[0] && warm?.read;
    if (preloaded) warm.read = null; // Transfer ownership from the hover box to the job.
    exitSelection();
    const job = { id: crypto.randomUUID(), clipboard: null, cancelled: false, articles };
    state.backgroundJobs.set(job.id, job);
    bindBackgroundEscape();
    try {
      const totalStart = nowMs();
      if (typeof xShotReadPosts !== "function") throw new Error("后台截图组件未加载，请刷新 X 页面后重试");
      // Only pre-arm clipboard write when this is the sole active background job
      // so queued captures never race concurrent navigator.clipboard.write calls.
      if (selection.outputAction === "download") {
        job.clipboard = null;
      } else if (state.backgroundJobs.size === 1) {
        job.clipboard = prepareBackgroundClipboard();
      } else {
        job.clipboard = { parts: [], deferredOnly: true };
      }
      showToast(
        state.backgroundJobs.size > 1
          ? `已加入后台队列（前方还有 ${state.backgroundJobs.size - 1} 条）…`
          : "正在后台生成截图…",
        "progress"
      );
      const scaleOption = Number(selection.exportScale);
      const dpr = [1, 2, 3].includes(scaleOption)
        ? scaleOption : Math.min(3, Math.max(2, window.devicePixelRatio || 2));
      const pageRead = preloaded || (canReadImages &&
        typeof xShotPreparePageImages === "function" && xShotPreparePageImages(articles[0]));
      job.pageRead = pageRead?.controller;
      const snapshotStart = nowMs();
      const snapshot = {
        theme: xShotReadPostTheme(),
        multi: Boolean(selection.multi),
        hideMetrics: Boolean(selection.hideMetrics),
        cardPadding: Boolean(selection.cardPadding),
        background: typeof xShotReadPostBackground === "function" ? xShotReadPostBackground(articles[0]) : "",
        dpr,
        posts: snapshotPosts(articles, selection)
      };
      const snapshotMs = roundMs(nowMs() - snapshotStart);
      const pageStart = nowMs();
      if (pageRead) {
        state.pendingPageRead = pageRead.take();
        try {
          const { images, direct } = await state.pendingPageRead;
          snapshot.pageImages = images;
          job.directImages = direct;
        } finally {
          state.pendingPageRead = null;
        }
      } else if (state.pendingPageRead) {
        // A later selection must not jump ahead of the first in the worker queue.
        await state.pendingPageRead;
      }
      if (job.cancelled) return;
      const pageReadMs = roundMs(nowMs() - pageStart);
      const roundTripStart = nowMs();
      const result = await runtime.sendMessage({
        type: "X_SHOT_SELECTION", jobId: job.id, selection, snapshot, copyInPage: Boolean(job.clipboard)
      });
      const roundTripMs = roundMs(nowMs() - roundTripStart);
      if (!result?.ok && !job.cancelled) throw new Error(result?.error || "后台没有返回结果");
      if (!job.cancelled) {
        const timings = {
          snapshotMs,
          pageReadMs, preloaded: Boolean(preloaded), directImages: job.directImages || 0,
          roundTripMs,
          totalMs: roundMs(nowMs() - totalStart),
          ...(result?.timings || {})
        };
        globalThis.__xShotLastTimings = timings;
        console.debug?.("[x-shot] background png", JSON.stringify(timings));
      }
    } catch (error) {
      if (!job.cancelled) {
        if (state.pendingClipboard?.jobId === job.id) {
          showPendingCopy(`下载失败：${error.message}`);
          return;
        }
        const canRetryOriginal = articles.length > 0 && articles.every((article) => article?.isConnected);
        showToast(
          `截图失败：${error?.message || String(error)}`,
          "error",
          canRetryOriginal
            ? {
              action: {
                label: "原样截图重试",
                onClick: () => {
                  if (state.job || state.selecting) return;
                  state.selectedArticles = articles;
                  startOriginalCapture(selection, false);
                }
              }
            }
            : undefined
        );
      }
    } finally {
      job.pageRead?.abort();
      job.clipboard?.reject?.(new Error("后台截图已结束"));
      state.backgroundJobs.delete(job.id);
      unbindBackgroundEscapeIfIdle();
    }
  }

  function canCopyPng() {
    return typeof navigator.clipboard?.write === "function" && typeof ClipboardItem === "function";
  }

  function prepareBackgroundClipboard() {
    if (!canCopyPng()) return { parts: [] };
    let resolve;
    let reject;
    const png = new Promise((ready, cancel) => {
      resolve = ready;
      reject = cancel;
    });
    png.catch(() => {});
    // Start while the clicked tab has focus. Chromium accepts the PNG later.
    try {
      const written = navigator.clipboard.write([new ClipboardItem({ "image/png": png })])
        .then(() => true, () => false);
      return { parts: [], resolve, reject, written };
    } catch (error) {
      // Some browsers refuse promise-valued ClipboardItems synchronously.
      reject(error);
      return { parts: [] };
    }
  }

  function clearPendingClipboard() {
    if (state.pendingClipboard?.timer != null) {
      clearTimeout(state.pendingClipboard.timer);
    }
    window.removeEventListener("pagehide", clearPendingClipboard);
    state.pendingClipboard = null;
  }

  function offerDeferredClipboardCopy(blob, jobId) {
    clearPendingClipboard();
    const timer = setTimeout(() => {
      if (state.pendingClipboard?.jobId !== jobId) return;
      clearPendingClipboard();
      const toast = document.getElementById("x-shot-toast");
      if (toast?.dataset.copyJob === jobId && toast.classList.contains("visible")) {
        showToast("待复制的截图已过期，请重新截图", "info");
      }
    }, 120_000);
    timer?.unref?.();
    state.pendingClipboard = { blob, timer, jobId };
    window.addEventListener("pagehide", clearPendingClipboard, { once: true });
    showPendingCopy(canCopyPng() ? "截图已生成，请点击复制到剪贴板" : "无法使用剪贴板，可手动下载截图");
  }

  function showPendingCopy(text) {
    const { jobId, manualCopyFailed } = state.pendingClipboard;
    const save = manualCopyFailed || !canCopyPng();
    showToast(text, "info", {
      copyJob: jobId,
      persist: true,
      action: {
        label: save ? "下载 PNG" : "点此复制",
        onClick: async () => {
          const pending = state.pendingClipboard;
          if (pending?.jobId !== jobId) return;
          try {
            if (save) downloadPageBlob(pending.blob, "x-post.png");
            else await navigator.clipboard.write([new ClipboardItem({ "image/png": pending.blob })]);
            if (state.pendingClipboard !== pending) return;
            clearPendingClipboard();
            if (save) showToast("已发起 PNG 下载", "info");
            else showToast("已复制到剪贴板", "success");
          } catch (error) {
            if (state.pendingClipboard !== pending) return;
            if (!save) pending.manualCopyFailed = true;
            showPendingCopy(save ? `下载失败：${error?.message || String(error)}` : "仍无法复制，可手动下载截图");
          }
        }
      }
    });
  }

  async function receiveBackgroundPng(message) {
    const job = state.backgroundJobs.get(message.jobId);
    if (!job || job.cancelled || !job.clipboard) throw new Error("原标签页已刷新，请重新截图");
    const clipboard = job.clipboard;
    let bytes;
    if (typeof Uint8Array.fromBase64 === "function") {
      bytes = Uint8Array.fromBase64(message.data);
    } else {
      const binary = atob(message.data);
      bytes = new Uint8Array(binary.length);
      for (let i = 0; i < bytes.length; i++) bytes[i] = binary.charCodeAt(i);
    }
    clipboard.parts.push(bytes);
    if (!message.last) return { ok: true };
    const blob = new Blob(clipboard.parts, { type: "image/png" });
    clipboard.parts.length = 0;

    if (typeof clipboard.resolve === "function") {
      clipboard.resolve(blob);
      if (await clipboard.written) return { ok: true };
    }
    return copyOrDeferPng(job, blob);
  }

  function requireOutputJob(jobId) {
    const job = state.backgroundJobs.get(jobId) || state.job;
    if (!job || job.id !== jobId || job.cancelled) throw new Error("截图任务已结束");
    return job;
  }

  async function copyOrDeferPng(job, blob) {
    // A user may have pressed Esc while a previous clipboard write was pending.
    requireOutputJob(job.id);
    if (!blob.size) throw new Error("截图为空，请重试");
    const hasFocus = typeof document.hasFocus !== "function" || document.hasFocus();
    if (hasFocus && canCopyPng()) {
      try {
        await navigator.clipboard.write([new ClipboardItem({ "image/png": blob })]);
        return { ok: true };
      } catch {
        requireOutputJob(job.id);
      }
    }
    offerDeferredClipboardCopy(blob, job.id);
    return { ok: true, deferredCopy: true };
  }

  async function triggerPageDownload({ jobId, dataUrl, filename = "x-post.png" }) {
    requireOutputJob(jobId);
    const response = await fetch(dataUrl);
    const blob = await response.blob();
    requireOutputJob(jobId);
    return downloadPageBlob(blob, filename);
  }

  function downloadPageBlob(blob, filename) {
    if (!blob.size) throw new Error("下载图片为空，请重试");
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = filename.split("/").pop() || "x-post.png";
    link.style.display = "none";
    const release = () => {
      clearTimeout(timer);
      window.removeEventListener("pagehide", release);
      URL.revokeObjectURL(url);
    };
    const timer = setTimeout(release, 30000);
    window.addEventListener("pagehide", release, { once: true });
    try {
      document.body.appendChild(link);
      link.click();
    } catch (error) {
      release();
      throw error;
    } finally {
      link.remove();
    }
    return { ok: true };
  }

  async function readWorkPosts(postId, includeParents, options = {}) {
    if (xShotStatusId(location.href) !== postId) return null;
    const controller = new AbortController();
    const { signal } = controller;
    const stop = () => controller.abort(new Error("后台标签页已被接管，截图已取消"));
    const checkPage = () => {
      if (!document.hidden || xShotStatusId(location.href) !== postId) stop();
    };
    const posts = [];
    let anchor = postId;
    const batch = typeof xShotCreateSnapshotBatch === "function" ? xShotCreateSnapshotBatch() : null;
    const sharedOptions = batch ? { ...options, batch } : options;
    const timer = setTimeout(() => controller.abort(new Error("后台读取帖子超时，请重试")), 30000);
    document.addEventListener("visibilitychange", checkPage, { signal });
    window.addEventListener("pagehide", stop, { signal });
    window.addEventListener("popstate", checkPage, { signal });
    window.navigation?.addEventListener("currententrychange", checkPage, { signal });
    try {
      checkPage();
      for (let attempt = 0; attempt < 14; attempt++) {
        signal.throwIfAborted();
        const articles = selectablePosts(postColumn());
        const index = articles.findIndex((article) => getStatusId(article) === anchor);
        if (index < 0 && !attempt) return null;
        if (index >= 0) {
          const items = includeParents ? articles.slice(0, index + (posts.length ? 0 : 1)) : [articles[index]];
          const resolved = [];
          // Only the temporary tab may promote lazy images. Never modify the timeline.
          if (typeof xShotWaitForCardImages === "function") {
            await Promise.all(items.map((article) => xShotWaitForCardImages(article, signal, 1500, true)));
          }
          for (const article of items) {
            checkPage();
            signal.throwIfAborted();
            const post = xShotReadPost(article, sharedOptions);
            resolved.push(post.needsLoad ? await xShotLoadPost(article, signal, sharedOptions) : post);
          }
          signal.throwIfAborted();
          posts.unshift(...resolved);
          if (!includeParents || (posts.length >= 2 && !posts[0].reply)) return posts;
          anchor = posts[0].id;
        }
        if (window.scrollY === 0) {
          if (!attempt) return null; // X may still be populating the thread above the focal post.
          break;
        }
        window.scrollTo({ top: Math.max(0, window.scrollY - innerHeight * 0.65), behavior: "instant" });
        await new Promise((resolve) => setTimeout(resolve, 250));
      }
      throw new Error("X 尚未加载完整的上游回复，请打开回复详情后重试");
    } finally {
      clearTimeout(timer);
      controller.abort();
      batch?.dispose();
    }
  }

  function onVisibilityChange() {
    if (document.hidden) cancelPageJob();
  }

  function cancelPageJob() {
    const job = state.job;
    if (!job) return;
    job.cancelled = true;
    if (state.pendingClipboard?.jobId === job.id) clearPendingClipboard();
    restorePage(job);
    runtime.sendMessage({ type: "X_SHOT_CANCEL", jobId: job.id }).catch(() => {});
  }

  function describeSelection(selected) {
    const articles = selectablePosts(postColumn(selected));
    const selectedIndex = articles.indexOf(selected);
    const selectedId = getStatusId(selected);
    const pageId = location.pathname.match(/\/status\/(\d+)/)?.[1] || null;
    const focalIndex = pageId ? articles.findIndex((article) => getStatusId(article) === pageId) : -1;

    let startIndex = selectedIndex;
    if (pageId && selectedId === pageId && selectedIndex > 0) {
      startIndex = 0;
    } else if (selectedIndex > focalIndex && focalIndex >= 0) {
      startIndex = focalIndex;
    }

    const selectedArticles = articles.slice(startIndex, selectedIndex + 1);
    const ids = selectedArticles.map(getStatusId);
    state.selectedArticles = selectedArticles;
    return { ids, selectedId, includeConversation: selectedArticles.length > 1 };
  }

  async function prepareCapture(selection, stillOnly, signal) {
    stillOnly ||= selection.multi;
    const selected = state.selectedArticles.at(-1);
    const root = selection.multi ? document : postColumn(selected?.isConnected ? selected : null);
    const all = new Set(selectablePosts(root));
    let findPost;
    const targets = selection.ids.map((id, i) => {
      const original = state.selectedArticles[i];
      if (all.has(original) && getStatusId(original) === id) return original;
      return id && (findPost ??= createPostFinder(all))(id);
    });
    if (!targets.length || targets.some((target) => !target)) {
      throw new Error("所选帖子已经变化，请重新选择");
    }

    state.originalScroll = { top: window.scrollY, left: window.scrollX };
    state.selectedArticles = targets;
    const postVideos = targets.map((article) => xShotPostMediaElements(article, "video"));
    state.recordingVideo = selection.multi ? null : postVideos.at(-1)[0] || null;
    state.videos = Array.from(new Set(postVideos.flat()))
      .map((video) => xShotPrepareVideo(video, stillOnly));
    if (state.recordingVideo) {
      let ancestor = state.recordingVideo.parentElement;
      while (ancestor && ancestor !== targets.at(-1)) {
        if (ancestor.scrollWidth > ancestor.clientWidth + 4) {
          state.originalMediaScrolls.push({ element: ancestor, left: ancestor.scrollLeft });
        }
        ancestor = ancestor.parentElement;
      }
      if (!stillOnly) {
        try { await seekToStart(state.recordingVideo, signal); } catch { /* a live source may not seek */ }
      }
      signal.throwIfAborted();
      state.recordingVideo.scrollIntoView({ block: "center", behavior: "instant" });
    }
    targets.forEach((article) => article.classList.add("x-shot-target"));
    document.documentElement.classList.add("x-shot-capturing");
    if (selection.hideMetrics) {
      for (const target of targets) {
        for (const bar of xShotEngagementBars(target)) hideForCapture(bar);
      }
    }
    hideTransientUi();
    watchNewPostsUi();
    await expandScrollableMedia(targets, signal, !stillOnly && state.recordingVideo ? "original" : selection.galleryLayout);
    signal.throwIfAborted();
    const refreshedVideo = selection.multi ? null : xShotPostMediaElements(targets.at(-1), "video")[0] || null;
    if (refreshedVideo && refreshedVideo !== state.recordingVideo) {
      state.recordingVideo = refreshedVideo;
      state.videos.push(xShotPrepareVideo(refreshedVideo, stillOnly));
    }
    if (!refreshedVideo) state.recordingVideo = null;
    // Eager images can still determine the full post height before capture.
    await waitForImages(false, signal);
    hideTransientUi();
    await animationFrames(2, signal);
    // The first frame may skip X_SHOT_SCROLL. Recheck the painted viewport
    // for newly mounted photos and reply controls before measuring the crop.
    const hid = hideTransientUi();
    const waited = await waitForImages(true, signal);
    if (hid || waited) await animationFrames(2, signal);
    signal.throwIfAborted();

    state.bounds = captureBounds();
    const topInset = measureTopInset(state.bounds);
    const theme = selection.cardPadding && typeof xShotReadPostTheme === "function" ? xShotReadPostTheme() : "light";
    return { ok: true, hasVideo: Boolean(state.recordingVideo), capture: {
      ...state.bounds, topInset, cardPadding: Boolean(selection.cardPadding), theme,
      scrollY: window.scrollY, viewportWidth: innerWidth,
      viewportHeight: innerHeight, documentHeight: document.documentElement.scrollHeight
    } };
  }

  function captureBounds() {
    const targets = state.selectedArticles;
    const { ids, multi } = state.job.selection;
    if (targets.some((article, index) => !article.isConnected || getStatusId(article) !== ids[index])) {
      throw new Error("所选帖子已经变化，请重试");
    }
    if (!multi) return measureBounds(targets, state.expandedMedia);
    const regions = targets.map((article) =>
      measureBounds([article], state.expandedMedia.filter(({ gallery }) => article.contains(gallery))));
    return { top: 0, left: 0, width: Math.max(...regions.map((region) => region.width)),
      height: regions.reduce((sum, region) => sum + region.height, 0), regions };
  }

  function measureBounds(targets, galleries) {
    const rects = targets.map((article) => xShotPostBox(article).getBoundingClientRect());
    const all = rects.concat(galleries.map(({ gallery }) => gallery.getBoundingClientRect()));
    const top = Math.min(...all.map((rect) => rect.top));
    const bottom = Math.max(...all.map((rect) => rect.bottom));
    const left = Math.min(...rects.map((rect) => rect.left));
    const right = Math.max(...rects.map((rect) => rect.right));
    if (bottom <= top || right <= left || left < -0.5 || right > innerWidth + 0.5) {
      throw new Error("帖子超出可截取范围，请调整窗口后重试");
    }
    return { top: top + scrollY, left, width: right - left, height: bottom - top };
  }

  function verifyPosition(position) {
    const bounds = captureBounds();
    const changed = (current, expected) => ["left", "top", "width", "height"].some(
      (key) => Math.abs(current[key] - expected[key]) > 0.5);
    if (position.scrollY !== scrollY || position.viewportWidth !== innerWidth ||
        position.viewportHeight !== innerHeight ||
        changed(bounds, state.bounds) || bounds.regions?.some((r, i) => changed(r, state.bounds.regions[i]))) {
      throw new Error("截图期间页面布局发生变化，请重试");
    }
    return { ok: true };
  }

  async function scrollAndSettle(y, signal) {
    const previousScrollY = window.scrollY;
    window.scrollTo({ top: y, behavior: "instant" });
    const scrolled = Math.abs(window.scrollY - previousScrollY) > 0.5;
    if (scrolled) {
      await animationFrames(1, signal);
      // A scroll can mount photo elements after the first paint. Discover
      // the visible images after that update so their loads are also awaited.
      await new Promise((resolve) => setTimeout(resolve, 120));
      signal.throwIfAborted();
    }
    const hid = hideTransientUi();
    const waited = await waitForImages(true, signal);
    if (hid || waited) await animationFrames(2, signal);
    else if (scrolled) await animationFrames(1, signal);
    signal.throwIfAborted();
    return {
      ok: true,
      scrollY: window.scrollY,
      viewportWidth: window.innerWidth,
      viewportHeight: window.innerHeight
    };
  }

  async function copyImageToClipboard(dataUrl, job) {
    const response = await fetch(dataUrl, { signal: job.controller.signal });
    return copyOrDeferPng(job, await response.blob());
  }

  function restorePage(job) {
    if (state.job !== job) return;
    state.job = null;
    clearInterval(job.heartbeat);
    job.controller.abort();
    window.removeEventListener("pagehide", cancelPageJob);
    document.removeEventListener("visibilitychange", onVisibilityChange);
    document.removeEventListener("keydown", onKeyDown, true);
    const toast = document.getElementById("x-shot-toast");
    if (toast?.dataset.kind === "progress") hideToast(toast);
    removeCalibrationMarkers();
    clearInterval(state.unmuteTimer);
    state.unmuteTimer = null;
    state.newPostsObserver?.disconnect();
    state.newPostsObserver = null;
    for (const snapshot of state.videos) xShotRestoreVideo(snapshot);
    document.documentElement.classList.remove("x-shot-capturing");
    state.selectedArticles.forEach((article) => article.classList.remove("x-shot-target"));
    state.expandedMedia.forEach(({ original, gallery }) => {
      original.classList.remove("x-shot-original-media-hidden");
      gallery.remove();
    });
    state.originalMediaScrolls.reverse().forEach(({ element, left }) => { element.scrollLeft = left; });
    state.hiddenTransient.forEach((element) =>
      element.classList.remove("x-shot-transient-hidden", "x-shot-new-posts-overlay", "x-shot-sticky-hidden"));
    if (state.originalScroll && (Math.abs(window.scrollY - state.originalScroll.top) > 0.5 ||
        Math.abs(window.scrollX - state.originalScroll.left) > 0.5)) {
      window.scrollTo({ ...state.originalScroll, behavior: "instant" });
    }
    state.originalScroll = null;
    state.selectedArticles = [];
    state.bounds = null;
    state.expandedMedia = [];
    state.originalMediaScrolls = [];
    state.hiddenTransient = [];
    state.videos = [];
    state.recordingVideo = null;
    state.recordingGeometry = null;
  }

  async function positionVideo(capture, signal) {
    const video = state.recordingVideo;
    if (!video || !document.contains(video)) return { ok: false, error: "所选视频已离开页面" };
    video.pause();
    video.muted = true;
    try { await seekToStart(video, signal); } catch { return { ok: false, error: "该视频不支持从开头播放" }; }
    signal.throwIfAborted();
    video.scrollIntoView({ block: "center", behavior: "instant" });
    await animationFrames(2, signal);
    signal.throwIfAborted();
    hideTransientUi();
    showCalibrationMarkers();
    await animationFrames(2, signal);
    signal.throwIfAborted();
    const rect = video.getBoundingClientRect();
    if (rect.width < 1 || rect.height < 1 || rect.top < 0 || rect.bottom > innerHeight || rect.left < 0 || rect.right > innerWidth) {
      return { ok: false, error: "视频无法完整显示在当前窗口；请扩大窗口后重试" };
    }
    const selected = state.selectedArticles.at(-1);
    const { photoImages, preservePostLayout } = xShotVideoMediaSources(selected, state.expandedMedia);
    const layout = {
      ok: true,
      viewport: { width: innerWidth, height: innerHeight },
      videoRect: { left: rect.left, top: rect.top, width: rect.width, height: rect.height },
      documentVideoRect: { left: rect.left + scrollX - capture.left, top: rect.top + scrollY - capture.top, width: rect.width, height: rect.height },
      preservePostLayout,
      backgroundColor: getComputedStyle(document.body).backgroundColor || "#000"
    };
    if (preservePostLayout) return layout;
    const photoRects = photoImages
      .map((image) => image.getBoundingClientRect())
      .filter((box) => box.width > 0 && box.height > 0)
      .map((box) => ({ left: box.left + scrollX - capture.left, top: box.top + scrollY - capture.top, width: box.width, height: box.height }));
    const textRect = selected?.querySelector('[data-testid="tweetText"]')?.getBoundingClientRect();
    const contentLeft = Math.max(capture.left - scrollX, Math.min(rect.left, textRect?.left ?? rect.left));
    const contentRight = Math.min(capture.left - scrollX + capture.width, Math.max(rect.right, textRect?.right ?? rect.right));
    const videoTop = rect.top + scrollY - capture.top;
    const mediaTop = Math.min(videoTop, ...photoRects.map((photo) => photo.top));
    const mediaBottom = Math.max(videoTop + rect.height, ...photoRects.map((photo) => photo.top + photo.height));
    return {
      ...layout,
      photoRects,
      contentArea: { left: contentLeft + scrollX - capture.left, width: contentRight - contentLeft },
      mediaTop,
      footerTop: xShotFooterTop(selected, mediaBottom, scrollY, capture.top)
    };
  }

  function removeCalibrationMarkers() {
    state.calibrationMarkers.forEach((marker) => marker.remove());
    state.calibrationMarkers = [];
  }

  function showCalibrationMarkers() {
    removeCalibrationMarkers();
    const definitions = [
      ["left:8px;top:8px", "#ff00ff"],
      ["right:8px;bottom:8px", "#00ffff"]
    ];
    for (const [position, color] of definitions) {
      const marker = document.createElement("div");
      marker.style.cssText = `position:fixed!important;${position};width:24px!important;height:24px!important;background:${color}!important;z-index:2147483647!important;pointer-events:none!important;opacity:1!important;border:0!important;box-shadow:none!important;mix-blend-mode:normal!important`;
      document.body.appendChild(marker);
      state.calibrationMarkers.push(marker);
    }
  }

  function readCalibrationMarkers() {
    if (state.calibrationMarkers.length !== 2 || state.calibrationMarkers.some((marker) => !document.contains(marker))) {
      return { ok: false, error: "录屏校准点已消失" };
    }
    const [first, second] = state.calibrationMarkers.map((marker) => {
      const rect = marker.getBoundingClientRect();
      return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
    });
    return { ok: true, markers: { first, second } };
  }

  async function readyVideo(signal) {
    removeCalibrationMarkers();
    await animationFrames(2, signal);
    signal.throwIfAborted();
    const video = state.recordingVideo;
    if (!video || !document.contains(video)) return { ok: false, error: "所选视频已离开页面" };
    const rect = video.getBoundingClientRect();
    if (rect.width < 1 || rect.height < 1 || rect.top < 0 || rect.bottom > innerHeight || rect.left < 0 || rect.right > innerWidth) {
      return { ok: false, error: "视频无法完整显示在当前窗口；请扩大窗口后重试" };
    }
    const videoRect = { left: rect.left, top: rect.top, width: rect.width, height: rect.height };
    state.recordingGeometry = { ...videoRect, viewportWidth: innerWidth, viewportHeight: innerHeight };
    return { ok: true, videoRect };
  }

  async function playVideo(signal) {
    const video = state.recordingVideo;
    if (!video) return { ok: false, error: "视频已不存在" };
    try {
      video.loop = false;
      video.volume = 1;
      video.muted = false;
      await video.play();
      signal.throwIfAborted();
      clearInterval(state.unmuteTimer);
      state.unmuteTimer = setInterval(() => {
        if (!document.contains(video)) return;
        video.muted = false;
        video.volume = 1;
      }, 250);
      return { ok: true };
    } catch (error) {
      return { ok: false, error: `视频无法播放：${error?.message || error}` };
    }
  }

  async function waitForVideoEnd(maxDurationMs, signal) {
    const video = state.recordingVideo;
    if (!video) return { ok: false, error: "视频已不存在" };
    const boundedMs = Math.min(30000, Math.max(1000, maxDurationMs || 30000));
    const result = await new Promise((resolve) => {
      let timer;
      let monitor;
      const finish = (value) => {
        clearTimeout(timer);
        clearInterval(monitor);
        signal.removeEventListener("abort", abort);
        video.removeEventListener("ended", done);
        resolve(value);
      };
      const done = () => finish({ ok: true });
      const abort = () => finish({ ok: false, error: "录制已取消" });
      signal.addEventListener("abort", abort, { once: true });
      let lastTime = video.currentTime;
      let lastProgress = performance.now();
      const check = () => {
        if (video.ended) return done();
        if (video.error || video.paused || video.seeking) return finish({ ok: false, error: "视频播放中断，请重试" });
        if (video.currentTime !== lastTime) {
          lastTime = video.currentTime;
          lastProgress = performance.now();
        } else if (performance.now() - lastProgress > 3000) {
          return finish({ ok: false, error: "视频缓冲时间过长，请等待加载后重试" });
        }
        if (!document.contains(video)) return finish({ ok: false, error: "视频在录制中离开页面" });
        const rect = video.getBoundingClientRect();
        const current = { left: rect.left, top: rect.top, width: rect.width, height: rect.height,
          viewportWidth: innerWidth, viewportHeight: innerHeight };
        if (xShotVideoGeometryChanged(state.recordingGeometry, current)) {
          finish({ ok: false, error: "视频位置在录制中变化，已停止以避免画面重影；请重试" });
        }
      };
      timer = setTimeout(done, boundedMs);
      monitor = setInterval(check, 100);
      video.addEventListener("ended", done, { once: true });
      if (video.ended) done();
      else check();
    });
    signal.throwIfAborted();
    video.pause();
    clearInterval(state.unmuteTimer);
    state.unmuteTimer = null;
    return result;
  }

  function seekToStart(video, signal) {
    video.currentTime = 0;
    if (!video.seeking && video.currentTime <= 0.1) return Promise.resolve();
    return new Promise((resolve, reject) => {
      const done = () => {
        clearTimeout(timer);
        video.removeEventListener("seeked", done);
        signal.removeEventListener("abort", done);
        if (signal.aborted || video.seeking || video.currentTime > 0.1) reject(new Error("视频定位失败"));
        else resolve();
      };
      const timer = setTimeout(done, 1500);
      signal.addEventListener("abort", done, { once: true });
      video.addEventListener("seeked", done, { once: true });
    });
  }

  function hideTransientUi() {
    let changed = false;
    for (const article of state.selectedArticles) {
      for (const composer of xShotReplyComposers(article, xShotPostBox(article))) {
        if (hideForCapture(composer)) changed = true;
      }
    }
    if (xShotHideProfilePreviews(document, state.hiddenTransient)) changed = true;
    for (const overlay of document.querySelectorAll('#immersive-translate-popup, [data-testid="toast"]')) {
      if (hideForCapture(overlay)) changed = true;
    }
    if (hideNewPostsUi(document)) changed = true;
    if (hideTopStickyHeaders()) changed = true;
    return changed;
  }

  function hideForCapture(element, className = "x-shot-transient-hidden") {
    if (element.classList.contains(className)) return false;
    element.classList.add(className);
    state.hiddenTransient.push(element);
    return true;
  }

  function horizontalSpanFromBounds(bounds) {
    if (bounds?.regions?.length) {
      const left = Math.max(0, Math.min(...bounds.regions.map((region) => region.left)));
      const right = Math.min(window.innerWidth, Math.max(...bounds.regions.map((region) => region.left + region.width)));
      if (right - left > 2) return { left, right };
    } else if (bounds && Number.isFinite(bounds.left) && Number.isFinite(bounds.width)) {
      const left = Math.max(0, bounds.left);
      const right = Math.min(window.innerWidth, bounds.left + bounds.width);
      if (right - left > 2) return { left, right };
    }
    return columnHorizontalBounds();
  }

  function columnHorizontalBounds() {
    const column = postColumn(state.selectedArticles[0]);
    const columnRect = column instanceof Element ? column.getBoundingClientRect() : null;
    if (columnRect?.width > 0) {
      return { left: Math.max(0, columnRect.left), right: Math.min(window.innerWidth, columnRect.right) };
    }
    const articleRect = state.selectedArticles[0]?.getBoundingClientRect();
    if (articleRect?.width > 0) {
      return { left: Math.max(0, articleRect.left), right: Math.min(window.innerWidth, articleRect.right) };
    }
    return { left: 0, right: window.innerWidth };
  }

  function findTopStickyOccluders({ left, right }, targets) {
    const span = right - left;
    const viewportH = window.innerHeight;
    if (span <= 2 || viewportH <= 0 || typeof document.elementsFromPoint !== "function") return [];
    const maxInset = Math.min(160, viewportH * 0.25);
    const margin = Math.min(16, span * 0.1);
    const xs = [...new Set([
      left + margin,
      left + span * 0.25,
      left + span * 0.5,
      left + span * 0.75,
      right - margin
    ].map((x) => Math.max(0, Math.min(window.innerWidth - 1, Math.round(x)))))];

    const isProtected = (element) =>
      !element ||
      element === document.body ||
      element === document.documentElement ||
      element.matches?.(`main, #layers, ${PRIMARY_SELECTOR}`) ||
      targets.some((target) => target === element || target.contains(element) || element.contains(target));

    const occluders = new Set();
    let allowedTop = 4;
    let probeY = 12;
    for (let pass = 0; pass < 3; pass += 1) {
      const y = Math.min(viewportH - 1, Math.max(0, Math.round(probeY)));
      let passBottom = 0;
      for (const x of xs) {
        for (const hit of document.elementsFromPoint(x, y)) {
          let outermost = null;
          for (let node = hit; node && !isProtected(node); node = node.parentElement) {
            const style = getComputedStyle(node);
            if (style.display === "none" || style.visibility !== "visible" || Number(style.opacity) === 0) continue;
            if (style.position !== "sticky" && style.position !== "fixed") continue;
            const rect = node.getBoundingClientRect();
            if (rect.width > 0 && rect.height > 0 && rect.top <= allowedTop && rect.bottom > 0 &&
                rect.bottom <= maxInset && rect.right > left + 1 && rect.left < right - 1) {
              outermost = node;
            }
          }
          if (outermost && !occluders.has(outermost)) {
            occluders.add(outermost);
            passBottom = Math.max(passBottom, outermost.getBoundingClientRect().bottom);
          }
        }
      }
      if (!passBottom) break;
      allowedTop = passBottom + 4;
      probeY = passBottom + 12;
      if (probeY >= maxInset) break;
    }
    return [...occluders];
  }

  function hideTopStickyHeaders() {
    const occluders = findTopStickyOccluders(columnHorizontalBounds(), state.selectedArticles);
    let changed = false;
    for (const occluder of occluders) {
      if (hideForCapture(occluder, "x-shot-sticky-hidden")) changed = true;
    }
    return changed;
  }

  function measureTopInset(bounds) {
    const occluders = findTopStickyOccluders(horizontalSpanFromBounds(bounds), state.selectedArticles);
    if (!occluders.length) return 0;
    return Math.max(0, ...occluders.map((element) => Math.ceil(element.getBoundingClientRect().bottom)));
  }

  function hideNewPostsUi(root) {
    let changed = false;
    const candidates = Array.from(root.querySelectorAll(POST_NOTICE_SELECTOR));
    const containingControl = root instanceof Element && root.closest(POST_NOTICE_SELECTOR);
    if (containingControl) candidates.unshift(containingControl);
    for (const candidate of candidates) {
      const control = candidate.matches(PILL_LABEL)
        ? candidate.closest(POST_NOTICE_ACTION) || candidate.closest(POST_NOTICE_STATUS) || candidate
        : candidate;
      if (control.closest(`${ARTICLE_SELECTOR}, .x-shot-new-posts-overlay, .x-shot-transient-hidden`) ||
          control.querySelector(ARTICLE_SELECTOR)) continue;
      const status = control.closest(POST_NOTICE_STATUS);
      const hasPillLabel = control.matches(PILL_LABEL) || Boolean((status || control).querySelector(PILL_LABEL));
      const label = [control.getAttribute("aria-label"), control.getAttribute("title"), control.textContent]
        .filter(Boolean).join(" ").replace(/\s+/g, " ");
      const labeled = NEW_POST_LABELS.some((pattern) => pattern.test(label));
      if (!labeled && !hasPillLabel) continue;
      if (!status && !hasPillLabel) {
        if (hideForCapture(control)) changed = true;
        continue;
      }
      const overlay = newPostsOverlay(status || control);
      if (!labeled && !status && overlay === control && !isFloating(control)) continue;
      if (hideForCapture(overlay, "x-shot-new-posts-overlay")) changed = true;
    }
    return changed;
  }

  function isFloating(element) {
    return ["sticky", "fixed", "absolute"].includes(getComputedStyle(element).position);
  }

  function newPostsOverlay(control) {
    // The ARIA status can sit inside the painted sticky or positioned pill wrapper.
    for (let parent = control.parentElement; parent; parent = parent.parentElement) {
      if (parent.matches(`body, main, #layers, ${PRIMARY_SELECTOR}`) || parent.querySelector(ARTICLE_SELECTOR)) break;
      if (isFloating(parent)) return parent;
    }
    return control;
  }

  function watchNewPostsUi() {
    state.newPostsObserver?.disconnect();
    state.newPostsObserver = new MutationObserver((mutations) => {
      const roots = new Set();
      for (const mutation of mutations) {
        const target = mutation.target instanceof Element ? mutation.target : mutation.target.parentElement;
        const control = target?.closest(POST_NOTICE_SELECTOR);
        if (control) roots.add(control);
        for (const node of mutation.addedNodes) {
          if (node instanceof Element && !node.closest(ARTICLE_SELECTOR)) roots.add(node);
        }
      }
      roots.forEach(hideNewPostsUi);
    });
    state.newPostsObserver.observe(document.body, {
      subtree: true, childList: true, characterData: true, attributes: true,
      attributeFilter: ["aria-label", "title", "data-testid", "role", "href"]
    });
  }

  async function expandScrollableMedia(articles, signal, layout) {
    const processedScrollers = new Set();
    const processedBlocks = new Set();
    for (const article of articles) {
      const mediaItems = xShotPostMediaElements(article, 'a[href*="/photo/"], a[href*="/photo/"] img, img[src*="pbs.twimg.com/media"], video');
      for (const item of mediaItems) {
        const scroller = findHorizontalScroller(item, article);
        if (!scroller) {
          const link = xShotComposedClosest(item, 'a[href*="/photo/1"]');
          if (layout !== "original" && link && typeof xShotLargePhotoGrid === "function") {
            const grid = xShotLargePhotoGridTarget(link);
            if (!grid || processedBlocks.has(grid)) continue;
            const items = xShotLargePhotoGrid(link);
            if (items) await insertGallery(grid, items);
          }
          continue;
        }
        if (processedScrollers.has(scroller)) continue;
        processedScrollers.add(scroller);

        const originalScrollLeft = scroller.scrollLeft;
        state.originalMediaScrolls.push({ element: scroller, left: originalScrollLeft });
        const mediaRoot = xShotComposedClosest(scroller, "article") || article;
        const mediaPostId = getStatusId(mediaRoot) ||
          xShotStatusId(xShotComposedClosest(mediaRoot, "[data-href]")?.getAttribute("data-href")) ||
          getStatusId(article);
        const mounted = xShotReadMountedCarousel(scroller, mediaPostId);
        const items = mounted || await collectCarouselImages(scroller, signal);
        signal.throwIfAborted();
        if (!mounted) scroller.scrollLeft = originalScrollLeft;
        if (items.length < 2 && !scroller.querySelector("video")) continue;
        if (!items.length) continue;

        const mediaBlock = xShotCarouselMediaBlock(scroller, mediaRoot);
        if (!mediaBlock || processedBlocks.has(mediaBlock)) continue;
        await insertGallery(mediaBlock, items);
      }
    }

    async function insertGallery(mediaBlock, items) {
      processedBlocks.add(mediaBlock);
      const gallery = buildMediaGallery(items, layout);
      // Mixed carousels must keep the playable video visible in the post.
      if (!mediaBlock.querySelector("video")) mediaBlock.classList.add("x-shot-original-media-hidden");
      mediaBlock.insertAdjacentElement("afterend", gallery);
      state.expandedMedia.push({ original: mediaBlock, gallery });
      await xShotWaitForImageElements(Array.from(gallery.querySelectorAll("img")), 3000, signal, { requireLoaded: true });
      signal.throwIfAborted();
      if (layout !== "original" && items.length >= 2) {
        const measured = xShotMeasuredGalleryItems(gallery, items);
        if (measured.some((item, i) => item.width !== items[i].width || item.height !== items[i].height)) {
          const updated = xShotBuildGallery(measured, layout);
          // Keep the loaded image nodes when regrouping rows.
          const images = gallery.querySelectorAll("img");
          updated.querySelectorAll("img").forEach((next, i) => {
            images[i].style.cssText = next.style.cssText;
            next.replaceWith(images[i]);
          });
          gallery.replaceChildren(...updated.children);
        }
      }
    }
  }

  function findHorizontalScroller(mediaElement, article) {
    return xShotHorizontalScroller(mediaElement, article);
  }

  async function collectCarouselImages(scroller, signal) {
    const collected = new Map();
    const collectVisible = (direction) => {
      const bounds = scroller.getBoundingClientRect();
      let bestOverlap = 0;
      let visibleAsset = false;
      for (const image of xShotDeepQueryAll(scroller, "img")) {
        const src = image.currentSrc || image.getAttribute("src") || image.src;
        let photoLink = xShotComposedClosest(image, 'a[href*="/photo/"]');
        if (!photoLink) {
          for (let parent = xShotComposedParent(image); parent && parent !== scroller; parent = xShotComposedParent(parent)) {
            const links = parent.querySelectorAll?.('a[href*="/photo/"]') || [];
            if (links.length === 1) {
              photoLink = links[0];
              break;
            }
            if (links.length > 1) break;
          }
        }
        if (!src || (!photoLink && !/pbs\.twimg\.com\/media\//i.test(src))) continue;
        const key = xShotNormalizeMediaKey(src);
        const node = photoLink || image;
        const rect = node.getBoundingClientRect();
        const offset = direction > 0 ? rect.left - bounds.left : bounds.right - rect.right;
        const position = Math.round(direction * scroller.scrollLeft + offset);
        if (!collected.has(key)) {
          collected.set(key, {
            src,
            alt: image.alt || "帖子图片",
            width: image.naturalWidth || image.width,
            height: image.naturalHeight || image.height,
            position
          });
        }
        const overlap = Math.min(rect.right, bounds.right) - Math.max(rect.left, bounds.left);
        if (overlap > bestOverlap) {
          bestOverlap = overlap;
          visibleAsset = Boolean(src);
        }
      }
      return visibleAsset;
    };

    const { reachedEnd, passedLimit } = await xShotScanCarouselTrack(scroller, collectVisible, {
      deadline: performance.now() + 8000,
      stepRatio: 0.85,
      maxPasses: 30,
      stepWaitMs: 600,
      signal
    });
    if (passedLimit) throw new Error("横向图库过长，无法完整截取");
    if (!reachedEnd) throw new Error("横向图库未加载完整，请稍后重试");
    return Array.from(collected.values()).sort((a, b) => a.position - b.position);
  }

  function buildMediaGallery(items, layout) {
    if (layout !== "original" && items.length >= 2) {
      const gallery = xShotBuildGallery(items, layout);
      gallery.className = "x-shot-media-gallery";
      gallery.style.setProperty("display", "flex", "important");
      return gallery;
    }
    const gallery = document.createElement("div");
    gallery.className = "x-shot-media-gallery";
    gallery.dataset.count = String(items.length);

    items.forEach((item, index) => {
      const cell = document.createElement("div");
      cell.className = "x-shot-media-cell";
      const image = document.createElement("img");
      image.src = item.src;
      image.alt = item.alt;
      image.decoding = "sync";
      image.dataset.index = String(index + 1);
      if (item.width && item.height) image.style.aspectRatio = `${item.width} / ${item.height}`;
      cell.appendChild(image);
      gallery.appendChild(cell);
    });
    return gallery;
  }

  function isVisible(element) {
    const rect = element.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0 && getComputedStyle(element).visibility === "visible";
  }

  async function waitForImages(visibleOnly, signal) {
    // Wait for offscreen lazy images when their segment enters the viewport.
    // Eager images also settle layout during preparation; hidden gallery
    // originals never contribute to either the layout or the current frame.
    const images = state.selectedArticles.flatMap((article) => xShotDeepQueryAll(article, "img"))
      .filter((image) => {
        if (!image.getClientRects().length) return false;
        if (!visibleOnly && image.loading !== "lazy") return true;
        const rect = image.getBoundingClientRect();
        return rect.bottom > 0 && rect.top < window.innerHeight &&
          rect.right > 0 && rect.left < window.innerWidth;
      });
    const waitedLoad = await xShotWaitForImageElements(images, 1500, signal, { requireLoaded: true, ignoreHidden: true });
    const waitedDecode = visibleOnly ? await decodeReadyImages(images, 350, signal) : false;
    return waitedLoad || waitedDecode;
  }

  async function decodeReadyImages(images, timeout, signal) {
    signal.throwIfAborted();
    const decodable = images.filter((image) =>
      image.complete && image.naturalWidth && typeof image.decode === "function"
    );
    if (!decodable.length) return false;
    const started = performance.now();
    let timer;
    let onAbort;
    try {
      await Promise.race([
        Promise.allSettled(decodable.map((image) => {
          try { return Promise.resolve(image.decode()); }
          catch { return Promise.resolve(); }
        })),
        new Promise((resolve, reject) => {
          onAbort = () => reject(signal.reason);
          timer = setTimeout(resolve, timeout);
          signal.addEventListener("abort", onAbort, { once: true });
        })
      ]);
    } finally {
      clearTimeout(timer);
      signal.removeEventListener("abort", onAbort);
    }
    signal.throwIfAborted();
    return performance.now() - started > 8;
  }

  function animationFrames(count, signal) {
    signal.throwIfAborted();
    return new Promise((resolve, reject) => {
      let frame;
      const abort = () => {
        cancelAnimationFrame(frame);
        reject(signal.reason);
      };
      signal.addEventListener("abort", abort, { once: true });
      const next = () => {
        if (count-- > 0) frame = requestAnimationFrame(next);
        else {
          signal.removeEventListener("abort", abort);
          resolve();
        }
      };
      next();
    });
  }

  function isDismissibleToast(kind) {
    return kind === "success" || kind === "error" || kind === "info";
  }

  function showPopoverSafe(toast) {
    if (typeof toast?.showPopover !== "function") return;
    try {
      if (!toast.matches?.(":popover-open")) toast.showPopover();
    } catch { /* Ignore detached or unsupported popover states. */ }
  }

  function hidePopoverSafe(toast) {
    if (typeof toast?.hidePopover !== "function") return;
    try {
      if (!toast.matches || toast.matches(":popover-open")) toast.hidePopover();
    } catch { /* Ignore detached or unsupported popover states. */ }
  }

  function pauseToastTimer() {
    if (state.toastTimer == null) return;
    clearTimeout(state.toastTimer);
    state.toastTimer = null;
    state.toastRemaining = Math.max(0, state.toastRemaining - (performance.now() - state.toastStartedAt));
  }

  function resumeToastTimer(toast) {
    if (!toast?.classList.contains("visible") || state.toastPaused || document.hidden ||
        state.toastRemaining <= 0 || state.toastTimer != null) return;
    state.toastStartedAt = performance.now();
    state.toastTimer = setTimeout(() => {
      state.toastTimer = null;
      state.toastRemaining = 0;
      hideToast(toast);
    }, state.toastRemaining);
  }

  function buildToastIcon(kind) {
    const svgNS = "http://www.w3.org/2000/svg";
    if (kind !== "success" && kind !== "error" && kind !== "progress") return null;
    const wrapper = document.createElement("span");
    wrapper.className = "x-shot-toast-icon";
    wrapper.setAttribute("aria-hidden", "true");
    const svg = document.createElementNS(svgNS, "svg");
    svg.setAttribute("aria-hidden", "true");
    svg.setAttribute("viewBox", "0 0 24 24");
    svg.setAttribute("width", "24");
    svg.setAttribute("height", "24");

    if (kind === "success") {
      svg.setAttribute("fill", "currentColor");
      const path = document.createElementNS(svgNS, "path");
      path.setAttribute("fill-rule", "evenodd");
      path.setAttribute("clip-rule", "evenodd");
      path.setAttribute("d", "M12 2a10 10 0 1 1 0 20 10 10 0 0 1 0-20m-1.37 11.54-1.96-1.78-1.34 1.48 3.54 3.22 5.41-6.84-1.56-1.24z");
      svg.appendChild(path);
    } else if (kind === "error") {
      svg.setAttribute("fill", "currentColor");
      const backing = document.createElementNS(svgNS, "circle");
      backing.setAttribute("fill", "#ffffff");
      backing.setAttribute("cx", "12");
      backing.setAttribute("cy", "12");
      backing.setAttribute("r", "10");
      const path = document.createElementNS(svgNS, "path");
      path.setAttribute("fill-rule", "evenodd");
      path.setAttribute("clip-rule", "evenodd");
      path.setAttribute("d", "M12 2a10 10 0 1 1 0 20 10 10 0 0 1 0-20m0 8.59-2.3-2.3-1.4 1.42L10.57 12 8.3 14.3l1.42 1.4L12 13.42l2.3 2.3 1.4-1.42-2.28-2.3 2.3-2.3-1.42-1.4z");
      svg.append(backing, path);
    } else {
      svg.setAttribute("class", "x-shot-toast-spinner");
      svg.setAttribute("fill", "none");
      const track = document.createElementNS(svgNS, "circle");
      track.setAttribute("opacity", "0.2");
      track.setAttribute("cx", "12");
      track.setAttribute("cy", "12");
      track.setAttribute("r", "10.75");
      track.setAttribute("stroke", "currentColor");
      track.setAttribute("stroke-width", "2.5");
      const arc = document.createElementNS(svgNS, "circle");
      arc.setAttribute("cx", "12");
      arc.setAttribute("cy", "12");
      arc.setAttribute("pathLength", "100");
      arc.setAttribute("r", "10.75");
      arc.setAttribute("stroke", "currentColor");
      arc.setAttribute("stroke-dasharray", "25 75");
      arc.setAttribute("stroke-linecap", "round");
      arc.setAttribute("stroke-width", "2.5");
      svg.append(track, arc);
    }
    wrapper.appendChild(svg);
    return wrapper;
  }

  function ensureToast() {
    let toast = document.getElementById("x-shot-toast");
    if (!toast) {
      toast = document.createElement("div");
      toast.id = "x-shot-toast";
      toast.setAttribute("role", "status");
      toast.setAttribute("aria-live", "polite");
      toast.setAttribute("aria-atomic", "true");
      if ("popover" in toast) toast.popover = "manual";

      toast.addEventListener("pointerenter", () => {
        if (!toast.classList.contains("visible") || !isDismissibleToast(toast.dataset.kind)) return;
        state.toastPaused = true;
        pauseToastTimer();
      });
      toast.addEventListener("pointerleave", () => {
        state.toastPaused = false;
        resumeToastTimer(toast);
      });
      toast.addEventListener("pointerdown", (event) => {
        if (event.button > 0 || !toast.classList.contains("visible") || !isDismissibleToast(toast.dataset.kind)) return;
        if (event.target?.closest?.("button")) return;
        pauseToastTimer();
        toast.classList.remove("x-shot-toast-snapback");
        state.toastSwipe = { pointerId: event.pointerId, startY: event.clientY, startTime: performance.now(), dy: 0 };
        try { toast.setPointerCapture?.(event.pointerId); } catch { /* Ignore capture errors. */ }
      });
      toast.addEventListener("pointermove", (event) => {
        if (!state.toastSwipe || event.pointerId !== state.toastSwipe.pointerId) return;
        const dy = Math.max(0, event.clientY - state.toastSwipe.startY);
        state.toastSwipe.dy = dy;
        if (dy > 2) toast.classList.add("x-shot-toast-swiping");
        toast.style.setProperty("--x-shot-swipe-y", `${dy}px`);
      });
      const endSwipe = (event) => {
        if (!state.toastSwipe || event.pointerId !== state.toastSwipe.pointerId) return;
        const { dy, startTime } = state.toastSwipe;
        state.toastSwipe = null;
        toast.classList.remove("x-shot-toast-swiping");
        const velocity = dy / Math.max(1, performance.now() - startTime);
        if (event.type === "pointerup" && (dy >= 45 || (dy > 8 && velocity > 0.11))) {
          hideToast(toast, { swiped: true });
          return;
        }
        toast.style.removeProperty("--x-shot-swipe-y");
        if (dy > 2) toast.classList.add("x-shot-toast-snapback");
        resumeToastTimer(toast);
      };
      toast.addEventListener("pointerup", endSwipe);
      toast.addEventListener("pointercancel", endSwipe);
      toast.addEventListener("animationend", (event) => {
        if ((event.animationName === "x-shot-toast-leave" || event.animationName === "x-shot-toast-swipe-out") &&
            !toast.classList.contains("visible")) {
          toast.classList.remove("x-shot-toast-leaving", "x-shot-toast-swipe-out", "x-shot-toast-swiped");
          toast.style.removeProperty("--x-shot-swipe-y");
          hidePopoverSafe(toast);
        }
      });

      document.documentElement.appendChild(toast);
    }

    if (!state.toastGlobalsBound) {
      state.toastGlobalsBound = true;
      document.addEventListener("visibilitychange", () => {
        const current = document.getElementById("x-shot-toast");
        if (document.hidden) pauseToastTimer();
        else resumeToastTimer(current);
      });
      document.addEventListener("fullscreenchange", () => {
        const current = document.getElementById("x-shot-toast");
        if (current?.classList.contains("visible")) showPopoverSafe(current);
      });
    }
    return toast;
  }

  function hideToast(toast, { swiped = false } = {}) {
    clearTimeout(state.toastTimer);
    state.toastTimer = null;
    state.toastRemaining = 0;
    state.toastSwipe = null;
    if (!toast?.classList.contains("visible")) return;
    toast.classList.remove("visible", "x-shot-toast-swiping", "x-shot-toast-snapback");
    // A notice hidden during capture should not flash when the page is restored.
    if (document.documentElement.classList.contains("x-shot-capturing")) {
      toast.classList.remove("x-shot-toast-leaving", "x-shot-toast-swipe-out", "x-shot-toast-swiped");
      toast.style.removeProperty("--x-shot-swipe-y");
      hidePopoverSafe(toast);
      return;
    }
    if (swiped) {
      toast.classList.remove("x-shot-toast-leaving");
      toast.classList.add("x-shot-toast-swipe-out", "x-shot-toast-swiped");
    } else {
      toast.classList.remove("x-shot-toast-swipe-out", "x-shot-toast-swiped");
      toast.style.removeProperty("--x-shot-swipe-y");
      toast.classList.add("x-shot-toast-leaving");
    }
    const animating = typeof toast.getAnimations === "function" && toast.getAnimations().some(
      (animation) => animation.animationName === "x-shot-toast-leave" ||
        animation.animationName === "x-shot-toast-swipe-out"
    );
    if (!animating) hidePopoverSafe(toast);
  }

  function showToast(content, kind = "info", { action, persist = false, copyJob = "" } = {}) {
    const toast = ensureToast();
    toast.dataset.copyJob = copyJob;
    // A previous capture can finish while the user is picking the next post.
    // Update only the notice so a pointer-down on a HUD button survives.
    const hud = state.selecting && kind !== "selection" && toast.querySelector(".x-shot-hud");
    if (hud) {
      if (!state.selectionNotice) {
        state.selectionNotice = document.createElement("span");
        state.selectionNotice.className = "x-shot-hud-notice";
        hud.appendChild(state.selectionNotice);
      }
      const notice = state.selectionNotice;
      notice.dataset.copyJob = copyJob;
      notice.textContent = content;
      if (action) {
        notice.appendChild(makeHudChip(action.label, "", {
          className: "x-shot-toast-action",
          onClick: () => {
            if (!copyJob) exitSelection();
            action.onClick();
          }
        }));
      }
      return;
    }
    const changedKind = toast.dataset.kind !== kind;
    toast.dataset.kind = kind;

    const isElementContent = typeof content === "object" && content !== null;
    if (isElementContent) {
      toast.replaceChildren(content);
    } else {
      let textEl = toast.querySelector(".x-shot-toast-text");
      const existingAction = toast.querySelector(".x-shot-toast-action");
      if (changedKind || !textEl || Boolean(existingAction) !== Boolean(action) || action) {
        const children = [];
        const icon = buildToastIcon(kind);
        if (icon) children.push(icon);
        textEl = document.createElement("span");
        textEl.className = "x-shot-toast-text";
        children.push(textEl);
        if (action?.label && typeof action.onClick === "function") {
          const btn = document.createElement("button");
          btn.type = "button";
          btn.className = "x-shot-toast-action";
          btn.textContent = action.label;
          btn.addEventListener("click", (event) => {
            event.preventDefault();
            event.stopPropagation();
            hideToast(toast);
            action.onClick();
          });
          children.push(btn);
        }
        toast.replaceChildren(...children);
      }
      textEl.textContent = content;
    }

    toast.classList.remove(
      "x-shot-toast-leaving",
      "x-shot-toast-swipe-out",
      "x-shot-toast-swiping",
      "x-shot-toast-swiped",
      "x-shot-toast-snapback"
    );
    toast.style.removeProperty("--x-shot-swipe-y");
    showPopoverSafe(toast);
    toast.classList.add("visible");
    // Reuse the animation when a new kind replaces the current notice in place.
    if (changedKind && typeof toast.getAnimations === "function") {
      const entrance = toast.getAnimations().find((animation) => animation.animationName === "x-shot-toast-arrive");
      if (entrance) {
        entrance.currentTime = 0;
        entrance.play();
      }
    }
    clearTimeout(state.toastTimer);
    state.toastTimer = null;
    state.toastRemaining = (!persist && isDismissibleToast(kind)) ? (kind === "error" ? 12000 : 4000) : 0;
    resumeToastTimer(toast);
  }
})();
