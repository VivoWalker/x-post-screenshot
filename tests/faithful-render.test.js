const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const root = path.resolve(__dirname, "..");
const readSource = (file) => fs.readFileSync(path.join(root, file), "utf8");

function matchSimpleSelector(el, part) {
  if (!el || el.nodeType !== 1) return false;
  let rest = part.trim();
  if (!rest) return false;
  if (rest === "*") return true;
  const tagMatch = rest.match(/^([a-zA-Z][\w-]*)/);
  if (tagMatch) {
    if (el.localName !== tagMatch[1].toLowerCase()) return false;
    rest = rest.slice(tagMatch[0].length);
  }
  while (rest) {
    if (rest.startsWith("#")) {
      const m = rest.match(/^#([\w-]+)/);
      if (!m || el.getAttribute("id") !== m[1]) return false;
      rest = rest.slice(m[0].length);
    } else if (rest.startsWith(".")) {
      const m = rest.match(/^\.([\w-]+)/);
      const cls = (el.getAttribute("class") || "").split(/\s+/);
      if (!m || !cls.includes(m[1])) return false;
      rest = rest.slice(m[0].length);
    } else if (rest.startsWith("[")) {
      const m = rest.match(/^\[([^\]=*^$~|]+)(?:([*^$]?=)(?:"([^"]*)"|'([^']*)'|([^\]]*)))?(?:\s+i)?\]/);
      if (!m) return false;
      const attrVal = el.getAttribute(m[1]);
      if (attrVal == null) return false;
      const expected = m[3] ?? m[4] ?? m[5];
      if (m[2]) {
        const ci = m[0].endsWith(" i]");
        const actual = ci ? attrVal.toLowerCase() : attrVal;
        const target = ci ? expected.toLowerCase() : expected;
        if (m[2] === "=" && actual !== target) return false;
        if (m[2] === "*=" && !actual.includes(target)) return false;
        if (m[2] === "^=" && !actual.startsWith(target)) return false;
        if (m[2] === "$=" && !actual.endsWith(target)) return false;
      }
      rest = rest.slice(m[0].length);
    } else if (rest.startsWith(":not(")) {
      const end = rest.indexOf(")");
      if (end < 0) return false;
      if (matchSelectorList(el, rest.slice(5, end))) return false;
      rest = rest.slice(end + 1);
    } else if (rest.startsWith(":disabled")) {
      if (!el.hasAttribute("disabled")) return false;
      rest = rest.slice(9);
    } else {
      return false;
    }
  }
  return true;
}

function matchSelector(el, selector) {
  const tokens = selector.trim().match(/(?:\[[^\]]*\]|[^\s])+/g) || [];
  if (tokens.length === 1) return matchSimpleSelector(el, tokens[0]);
  if (!matchSimpleSelector(el, tokens.at(-1))) return false;
  let cur = el.parentElement;
  for (let i = tokens.length - 2; i >= 0; i--) {
    while (cur && !matchSimpleSelector(cur, tokens[i])) cur = cur.parentElement;
    if (!cur) return false;
    cur = cur.parentElement;
  }
  return true;
}

function matchSelectorList(el, selectorList) {
  if (!el || el.nodeType !== 1) return false;
  return selectorList.split(",").some((sel) => matchSelector(el, sel.trim()));
}

function createFakeDom(locationHref = "https://x.com/author/status/42") {
  const DEFAULT_PROPS = {
    color: "rgb(0, 0, 0)",
    "color-scheme": "light",
    "font-family": "sans-serif",
    "font-size": "16px",
    "font-weight": "400",
    "font-style": "normal",
    "line-height": "normal",
    "letter-spacing": "normal",
    "word-spacing": "normal",
    "text-align": "start",
    "text-transform": "none",
    "text-wrap-mode": "wrap",
    "white-space-collapse": "collapse",
    direction: "ltr",
    visibility: "visible",
    "-webkit-text-fill-color": "rgb(0, 0, 0)",
    "-webkit-text-stroke-width": "0px",
    "-webkit-text-stroke-color": "rgb(0, 0, 0)",
    "-webkit-line-clamp": "none",
    "-webkit-box-orient": "horizontal",
    fill: "rgb(0, 0, 0)",
    "fill-opacity": "1",
    "fill-rule": "nonzero",
    "clip-rule": "nonzero",
    stroke: "none",
    "stroke-width": "1px",
    display: "block",
    "box-sizing": "content-box",
    position: "static",
    top: "auto",
    right: "auto",
    bottom: "auto",
    left: "auto",
    "overflow-x": "visible",
    "overflow-y": "visible",
    opacity: "1",
    "clip-path": "none",
    "aspect-ratio": "auto",
    width: "auto",
    height: "auto",
    "min-width": "0px",
    "max-width": "none",
    "min-height": "0px",
    "max-height": "none",
    "margin-top": "0px",
    "margin-right": "0px",
    "margin-bottom": "0px",
    "margin-left": "0px",
    "padding-top": "0px",
    "padding-right": "0px",
    "padding-bottom": "0px",
    "padding-left": "0px",
    "flex-direction": "row",
    "flex-wrap": "nowrap",
    "justify-content": "normal",
    "align-items": "normal",
    "row-gap": "normal",
    "column-gap": "normal",
    "flex-grow": "0",
    "flex-shrink": "1",
    "flex-basis": "auto",
    "grid-template-columns": "none",
    "background-color": "rgba(0, 0, 0, 0)",
    "background-image": "none",
    "background-size": "auto",
    "background-position-x": "0%",
    "background-position-y": "0%",
    "background-repeat": "repeat",
    "background-origin": "padding-box",
    "background-attachment": "scroll",
    "border-top-width": "0px",
    "border-top-style": "none",
    "border-top-color": "rgb(0, 0, 0)",
    "border-right-width": "0px",
    "border-right-style": "none",
    "border-right-color": "rgb(0, 0, 0)",
    "border-bottom-width": "0px",
    "border-bottom-style": "none",
    "border-bottom-color": "rgb(0, 0, 0)",
    "border-left-width": "0px",
    "border-left-style": "none",
    "border-left-color": "rgb(0, 0, 0)",
    "border-top-left-radius": "0px",
    "border-top-right-radius": "0px",
    "border-bottom-right-radius": "0px",
    "border-bottom-left-radius": "0px",
    "box-shadow": "none",
    "text-decoration-line": "none",
    "text-decoration-color": "rgb(0, 0, 0)",
    "text-decoration-style": "solid",
    "text-decoration-thickness": "auto",
    "text-underline-offset": "auto",
    transform: "none",
    "transform-origin": "0px 0px",
    perspective: "none",
    "perspective-origin": "0px 0px",
    "offset-path": "none",
    "offset-anchor": "auto",
    "offset-position": "normal",
    "column-rule-style": "none",
    "column-rule-color": "rgb(0, 0, 0)",
    "text-emphasis-style": "none",
    "text-emphasis-color": "rgb(0, 0, 0)",
    "outline-style": "none",
    "outline-width": "0px",
    "outline-color": "rgb(0, 0, 0)",
    "outline-offset": "0px",
    "object-fit": "fill",
    content: "normal"
  };

  class FakeStyle {
    constructor(initial = {}) { this._map = { ...initial }; }
    setProperty(k, v) { this._map[k] = String(v); }
    getPropertyValue(k) { return this._map[k] ?? ""; }
    getPropertyPriority() { return ""; }
    removeProperty(k) { delete this._map[k]; }
    get width() { return this._map.width || ""; }
    set width(v) { this._map.width = v; }
    get height() { return this._map.height || ""; }
    set height(v) { this._map.height = v; }
    get display() { return this._map.display || ""; }
    set display(v) { this._map.display = v; }
    get minHeight() { return this._map["min-height"] || ""; }
    set minHeight(v) { this._map["min-height"] = v; }
    get cssText() { return Object.entries(this._map).map(([k, v]) => `${k}:${v}`).join(";"); }
    set cssText(text) {
      this._map = {};
      for (const decl of String(text).split(";")) {
        const idx = decl.indexOf(":");
        if (idx > 0) this._map[decl.slice(0, idx).trim()] = decl.slice(idx + 1).trim();
      }
    }
  }

  class FakeNode {
    constructor(nodeType) {
      this.nodeType = nodeType;
      this.childNodes = [];
      this.parentNode = null;
      this.parentElement = null;
    }
    get isConnected() {
      let cur = this;
      while (cur.parentNode) cur = cur.parentNode;
      return cur === doc || cur === doc.documentElement || Boolean(cur._host?.isConnected);
    }
    remove() {
      if (!this.parentNode) return;
      const idx = this.parentNode.childNodes.indexOf(this);
      if (idx >= 0) this.parentNode.childNodes.splice(idx, 1);
      this.parentNode = null;
      this.parentElement = null;
    }
  }

  class FakeText extends FakeNode {
    constructor(text) {
      super(3);
      this.nodeValue = text;
    }
  }

  class FakeElement extends FakeNode {
    constructor(tagName, namespaceURI = "http://www.w3.org/1999/xhtml") {
      super(1);
      this.localName = namespaceURI === "http://www.w3.org/2000/svg" ? tagName : tagName.toLowerCase();
      this.tagName = this.localName;
      this.namespaceURI = namespaceURI;
      this.attributesMap = new Map();
      this.dataset = {};
      this.style = new FakeStyle();
      this._computed = {};
      this._pseudos = {};
      this._rect = { left: 0, top: 0, width: 0, height: 0, right: 0, bottom: 0 };
      this._clientRects = [{ width: 10, height: 10 }];
      this.shadowRoot = null;
      this.scrollWidth = 0;
      this.clientWidth = 0;
      this.listeners = new Map();
    }
    setAttribute(name, value) { this.attributesMap.set(name, String(value)); }
    getAttribute(name) { return this.attributesMap.has(name) ? this.attributesMap.get(name) : null; }
    hasAttribute(name) { return this.attributesMap.has(name); }
    get id() { return this.getAttribute("id") || ""; }
    set id(v) { this.setAttribute("id", v); }
    get alt() { return this.getAttribute("alt") || ""; }
    set alt(v) { this.setAttribute("alt", v); }
    get children() { return this.childNodes.filter((c) => c.nodeType === 1); }
    get firstElementChild() { return this.children[0] || null; }
    get nextElementSibling() {
      const siblings = this.parentElement?.children || [];
      const idx = siblings.indexOf(this);
      return idx >= 0 ? siblings[idx + 1] || null : null;
    }
    get previousElementSibling() {
      const siblings = this.parentElement?.children || [];
      const idx = siblings.indexOf(this);
      return idx > 0 ? siblings[idx - 1] || null : null;
    }
    contains(other) {
      let cur = other;
      while (cur) {
        if (cur === this) return true;
        cur = cur.parentNode;
      }
      return false;
    }
    get textContent() {
      return this.childNodes.map((c) => c.nodeType === 3 ? c.nodeValue : c.textContent).join("");
    }
    set textContent(v) {
      this.childNodes = v ? [new FakeText(String(v))] : [];
      for (const c of this.childNodes) {
        c.parentNode = this;
        c.parentElement = this;
      }
    }
    append(...nodes) {
      for (const n of nodes) {
        const node = typeof n === "string" ? new FakeText(n) : n;
        node.remove?.();
        node.parentNode = this;
        if (this.nodeType === 1) node.parentElement = this;
        this.childNodes.push(node);
      }
    }
    insertAdjacentElement(where, el) {
      if (where === "afterend" && this.parentNode) {
        el.remove();
        const idx = this.parentNode.childNodes.indexOf(this);
        el.parentNode = this.parentNode;
        el.parentElement = this.parentElement;
        this.parentNode.childNodes.splice(idx + 1, 0, el);
      }
    }
    attachShadow({ mode }) {
      const sr = {
        mode,
        _host: this,
        childNodes: [],
        append(...nodes) {
          for (const n of nodes) {
            n.parentNode = this;
            n.parentElement = null;
            this.childNodes.push(n);
          }
        }
      };
      this.shadowRoot = sr;
      return sr;
    }
    addEventListener(type, fn) {
      if (!this.listeners.has(type)) this.listeners.set(type, new Set());
      this.listeners.get(type).add(fn);
    }
    removeEventListener(type, fn) {
      this.listeners.get(type)?.delete(fn);
    }
    matches(selector) { return matchSelectorList(this, selector); }
    closest(selector) {
      let cur = this;
      while (cur) {
        if (cur.nodeType === 1 && cur.matches(selector)) return cur;
        cur = cur.parentElement;
      }
      return null;
    }
    querySelectorAll(selector) {
      const results = [];
      const visit = (node) => {
        for (const child of node.childNodes || []) {
          if (child.nodeType === 1) {
            if (child.matches(selector)) results.push(child);
            visit(child);
          }
        }
      };
      visit(this);
      return results;
    }
    querySelector(selector) { return this.querySelectorAll(selector)[0] || null; }
    getBoundingClientRect() { return this._rect; }
    getClientRects() { return this._clientRects; }
    scrollIntoView() {}
    compareDocumentPosition(other) {
      const order = [];
      const walk = (n) => {
        order.push(n);
        for (const c of n.childNodes || []) walk(c);
      };
      walk(doc.documentElement);
      const a = order.indexOf(this);
      const b = order.indexOf(other);
      if (a >= 0 && b > a) return 4;
      if (a >= 0 && b >= 0 && b < a) return 2;
      return 0;
    }
  }

  const doc = {
    documentElement: null,
    head: null,
    body: null,
    baseURI: locationHref,
    styleSheets: [],
    fonts: [],
    createElement(tag) { return new FakeElement(tag); },
    createElementNS(ns, tag) { return new FakeElement(tag, ns); },
    createTextNode(text) { return new FakeText(text); },
    querySelector(sel) { return this.documentElement.querySelector(sel); },
    querySelectorAll(sel) { return this.documentElement.querySelectorAll(sel); },
    getElementById(id) { return this.querySelector(`#${id}`); }
  };
  doc.documentElement = new FakeElement("html");
  doc.head = new FakeElement("head");
  doc.body = new FakeElement("body");
  doc.documentElement.append(doc.head, doc.body);

  const propKeys = Object.keys(DEFAULT_PROPS);

  function buildComputedProxy(merged) {
    const obj = {
      length: propKeys.length,
      getPropertyValue: (k) => merged[k] ?? "",
      get backgroundColor() { return merged["background-color"]; },
      get backgroundImage() { return merged["background-image"]; },
      get borderBottomStyle() { return merged["border-bottom-style"]; },
      get borderBottomWidth() { return merged["border-bottom-width"]; },
      get borderBottomColor() { return merged["border-bottom-color"]; },
      get color() { return merged.color; },
      get colorScheme() { return merged["color-scheme"]; },
      get direction() { return merged.direction; },
      get display() { return merged.display; },
      get overflowX() { return merged["overflow-x"]; },
      get position() { return merged.position; },
      get opacity() { return merged.opacity; },
      get visibility() { return merged.visibility; },
      get width() { return merged.width; },
      get height() { return merged.height; }
    };
    propKeys.forEach((k, i) => { obj[i] = k; });
    return obj;
  }

  function getComputedStyle(el, pseudo = null) {
    const base = { ...DEFAULT_PROPS };
    if (el.localName === "span" || el.localName === "a" || el.localName === "strong") base.display = "inline";
    if (el.localName === "strong") base["font-weight"] = "700";
    if (el.localName === "button") {
      base.display = "inline-block";
      base["text-align"] = "center";
      base["background-color"] = "rgb(239, 239, 239)";
    }
    if (el.localName === "img") base.display = "inline-block";
    if (pseudo) {
      const p = el._pseudos?.[pseudo] || {};
      return buildComputedProxy({ ...base, display: "inline", ...p });
    }
    return buildComputedProxy({ ...base, ...el.style._map, ...el._computed });
  }

  return { doc, FakeElement, FakeText, getComputedStyle };
}

test("post-snapshot captures render tree, theme alpha compositing, Shadow DOM, pseudos, SVG defs, fonts, video frames, and leaves DOM intact", () => {
  const { doc, getComputedStyle } = createFakeDom("https://x.com/author/status/42");
  doc.body._computed = { "background-color": "rgb(21, 32, 43)" };

  const primary = doc.createElement("main");
  primary.setAttribute("data-testid", "primaryColumn");
  primary._computed = { "background-color": "rgba(0, 0, 0, 0)" };

  const cell = doc.createElement("div");
  cell.setAttribute("data-testid", "cellInnerDiv");
  cell._rect = { width: 598, height: 222, left: 0, top: 0, right: 598, bottom: 222 };
  cell._computed = {
    "border-bottom-style": "solid",
    "border-bottom-width": "1px",
    "border-bottom-color": "rgb(56, 68, 77)"
  };

  const article = doc.createElement("article");
  article.setAttribute("data-testid", "tweet");
  article._rect = { width: 598, height: 220, left: 0, top: 0, right: 598, bottom: 220 };
  article._computed = {
    display: "flex",
    "flex-direction": "column",
    width: "598px",
    height: "220px",
    "box-sizing": "border-box",
    "padding-left": "16px",
    "padding-right": "16px",
    color: "rgb(247, 249, 249)",
    "font-family": '"TwitterChirp", sans-serif',
    "outline-style": "solid",
    "outline-width": "2px",
    "outline-color": "rgb(29, 155, 240)"
  };

  // Flex row author line: text width must NOT be frozen on inline/flex-row children
  const authorRow = doc.createElement("div");
  authorRow.setAttribute("data-testid", "User-Name");
  authorRow._rect = { width: 520, height: 22, left: 0, top: 0, right: 520, bottom: 22 };
  authorRow._computed = { display: "flex", "flex-direction": "row", width: "520px", height: "22px" };
  const authorName = doc.createElement("div");
  authorName._rect = { width: 88, height: 20, left: 0, top: 0, right: 88, bottom: 20 };
  authorName._computed = { display: "flex", "flex-direction": "row", width: "88px", height: "20px", "font-weight": "700" };
  authorName.textContent = "Alice Author";
  const resetBtn = doc.createElement("button");
  resetBtn._rect = { width: 50, height: 20 };
  resetBtn._computed = {
    display: "flex",
    "text-align": "start",
    "background-color": "rgba(0, 0, 0, 0)",
    color: "rgb(247, 249, 249)"
  };
  resetBtn.textContent = "Follow";
  authorRow.append(authorName, resetBtn);

  // Thread vertical spacer (empty flex-grow column box gets min-height, not rigid height)
  const colWrap = doc.createElement("div");
  colWrap._rect = { width: 40, height: 100 };
  colWrap._computed = { display: "flex", "flex-direction": "column", width: "40px", height: "100px" };
  const threadLine = doc.createElement("div");
  threadLine._rect = { width: 2, height: 60 };
  threadLine._computed = {
    display: "flex",
    width: "2px",
    height: "60px",
    "flex-grow": "1",
    "background-color": "rgb(56, 68, 77)"
  };
  colWrap.append(threadLine);

  const permalink = doc.createElement("a");
  permalink.setAttribute("href", "/author/status/42");
  const timeEl = doc.createElement("time");
  timeEl.textContent = "12:00";
  permalink.append(timeEl);

  const scriptNoise = doc.createElement("script");
  scriptNoise.textContent = "alert(1)";
  const hoverNoise = doc.createElement("div");
  hoverNoise.setAttribute("data-testid", "hovercard");
  hoverNoise.textContent = "hover";
  const hiddenNoise = doc.createElement("div");
  hiddenNoise._computed = { display: "none" };
  hiddenNoise.textContent = "hidden";
  const fixedOverlay = doc.createElement("div");
  fixedOverlay._computed = { position: "fixed" };
  fixedOverlay.textContent = "floating-badge";

  const bodyText = doc.createElement("div");
  bodyText.setAttribute("data-testid", "tweetText");
  bodyText._rect = { width: 520, height: 48 };
  bodyText._computed = { display: "flex", "flex-direction": "column", "font-size": "15px", "line-height": "20px" };
  const mention = doc.createElement("a");
  mention.setAttribute("href", "https://x.com/target");
  mention._computed = { color: "rgb(29, 155, 240)" };
  mention.textContent = "@target";
  const dot = doc.createElement("span");
  dot._pseudos = { "::before": { content: '"·"', color: "rgb(139, 152, 165)" } };
  bodyText.append("Hi ", mention, dot);

  // Shadow DOM + <slot>
  const shadowHost = doc.createElement("div");
  shadowHost._rect = { width: 520, height: 24 };
  const sr = shadowHost.attachShadow({ mode: "closed" });
  const transLabel = doc.createElement("span");
  transLabel._computed = { color: "rgb(139, 152, 165)" };
  transLabel.textContent = "译文:";
  const slotEl = doc.createElement("slot");
  const slottedText = doc.createElement("span");
  slottedText.textContent = "你好世界";
  slotEl.assignedNodes = () => [slottedText];
  sr.append(transLabel, slotEl);

  // External SVG symbol + <use href="#ext-star">
  const spriteSvg = doc.createElementNS("http://www.w3.org/2000/svg", "svg");
  spriteSvg._computed = { display: "none" };
  const extSym = doc.createElementNS("http://www.w3.org/2000/svg", "symbol");
  extSym.setAttribute("id", "ext-star");
  extSym.setAttribute("viewBox", "0 0 10 10");
  const extPath = doc.createElementNS("http://www.w3.org/2000/svg", "path");
  extPath.setAttribute("d", "M0 0L10 10");
  extSym.append(extPath);
  const extGrad = doc.createElementNS("http://www.w3.org/2000/svg", "linearGradient");
  extGrad.setAttribute("id", "ext-grad");
  spriteSvg.append(extSym, extGrad);

  const badgeSvg = doc.createElementNS("http://www.w3.org/2000/svg", "svg");
  badgeSvg._rect = { width: 18, height: 18 };
  badgeSvg._computed = { display: "inline-block", width: "18px", height: "18px" };
  const useEl = doc.createElementNS("http://www.w3.org/2000/svg", "use");
  useEl.setAttribute("href", "#ext-star");
  const absFillPath = doc.createElementNS("http://www.w3.org/2000/svg", "path");
  absFillPath.setAttribute("d", "M1 1L9 9");
  absFillPath._computed = { fill: 'url("https://x.com/author/status/42#ext-grad")' };
  badgeSvg.append(useEl, absFillPath);

  // Video element with live frame capture support and poster fallback
  const liveVideo = doc.createElement("video");
  liveVideo.readyState = 4;
  liveVideo.videoWidth = 320;
  liveVideo.videoHeight = 180;
  liveVideo._rect = { width: 320, height: 180 };
  liveVideo._computed = { display: "block", width: "320px", height: "180px", "object-fit": "cover" };
  liveVideo.setAttribute("poster", "https://pbs.twimg.com/ext_tw_video_thumb/1/poster.jpg");

  // Photo inside PHOTO wrapper (marked m: 1) + rejected external URL
  const photoWrap = doc.createElement("div");
  photoWrap.setAttribute("data-testid", "tweetPhoto");
  const mainPhoto = doc.createElement("img");
  mainPhoto.setAttribute("src", "https://pbs.twimg.com/media/main.png");
  mainPhoto.naturalWidth = 600;
  mainPhoto.naturalHeight = 400;
  mainPhoto.complete = true;
  mainPhoto._rect = { width: 520, height: 340 };
  mainPhoto._computed = { display: "block", width: "520px", height: "340px" };
  const evilImg = doc.createElement("img");
  evilImg.setAttribute("src", "https://pbs.twimg.com.outside.test/evil.png");
  evilImg.setAttribute("alt", "bad");
  const hiddenDuplicateImg = doc.createElement("img");
  hiddenDuplicateImg.setAttribute("src", "https://pbs.twimg.com/media/hidden-dup.png");
  hiddenDuplicateImg._computed = { opacity: "0" };
  photoWrap.append(mainPhoto, evilImg, hiddenDuplicateImg);

  // Embedded quote frame
  const quoteBox = doc.createElement("div");
  quoteBox.setAttribute("data-testid", "quoteTweet");
  quoteBox.setAttribute("role", "link");
  quoteBox.setAttribute("data-href", "/q/status/55");
  quoteBox._rect = { width: 500, height: 60 };
  const qText = doc.createElement("div");
  qText.setAttribute("data-testid", "tweetText");
  qText.textContent = "Quoted content";
  quoteBox.append(qText);

  article.append(
    authorRow, colWrap, permalink, scriptNoise, hoverNoise, hiddenNoise, fixedOverlay,
    bodyText, shadowHost, badgeSvg, liveVideo, photoWrap, quoteBox
  );
  cell.append(article);
  primary.append(cell);
  doc.body.append(spriteSvg, primary);

  const origCreate = doc.createElement.bind(doc);
  doc.createElement = (tag) => {
    const el = origCreate(tag);
    if (tag === "canvas") {
      el.width = 0;
      el.height = 0;
      el.getContext = () => ({ drawImage() {} });
      el.toDataURL = (mime) => mime === "image/jpeg" ? "data:image/jpeg;base64,/9j/4AAQ" : "data:image/png;base64,iVBORw0K";
    }
    return el;
  };

  const ctx = vm.createContext({
    document: doc,
    location: { href: "https://x.com/author/status/42" },
    Node: { ELEMENT_NODE: 1, TEXT_NODE: 3, DOCUMENT_POSITION_FOLLOWING: 4 },
    URL,
    getComputedStyle,
    performance,
    requestAnimationFrame: () => { throw new Error("rAF must not be called"); }
  });
  ctx.document.fonts = new Set([{ status: "loaded", family: '"TwitterChirp"' }]);
  ctx.document.styleSheets = [{
    cssRules: [{
      cssRules: [{
        type: 5,
        style: {
          getPropertyValue: (k) => ({
            "font-family": '"TwitterChirp"',
            src: 'url("https://abs-0.twimg.com/fonts/v2/chirp.woff2") format("woff2"), url("https://evil.test/bad.woff2")',
            "font-weight": "400",
            "font-style": "normal"
          })[k] || ""
        }
      }]
    }]
  }];

  vm.runInContext(readSource("post-snapshot.js"), ctx);

  const beforeChildren = doc.body.childNodes.length;
  const post = ctx.xShotReadPost(article);
  assert.equal(doc.body.childNodes.length, beforeChildren);

  // Theme & alpha compositing checks
  assert.equal(ctx.xShotReadPostBackground(article), "rgb(21, 32, 43)");
  assert.equal(ctx.xShotReadPostTheme(), "dark");
  primary._computed = { "background-color": "rgba(21, 32, 43, 0.5)" };
  doc.body._computed = { "background-color": "rgb(255, 255, 255)" };
  assert.equal(ctx.xShotReadPostBackground(article), "rgb(138, 144, 149)");
  doc.body._computed = { "background-color": "rgb(0, 0, 0)" };
  primary._computed = { "background-color": "rgba(0, 0, 0, 0)" };
  assert.equal(ctx.xShotReadPostBackground(article), "rgb(0, 0, 0)");

  // Render structure checks
  assert.ok(post.render);
  assert.equal(post.render.width, 598);
  assert.equal(post.render.background, "rgb(21, 32, 43)");
  assert.equal(post.render.fonts.length, 1);
  assert.equal(post.render.fonts[0].src, "https://abs-0.twimg.com/fonts/v2/chirp.woff2");
  assert.equal(post.render.defs.length, 2);
  assert.equal(post.render.defs[0].t, "symbol");
  assert.equal(post.render.defs[0].a.id, "ext-star");
  assert.equal(post.render.defs[1].a.id, "ext-grad");

  const stylesJoined = post.render.styles.join("\n");
  assert.ok(stylesJoined.includes('fill:url("#ext-grad")'));
  assert.ok(!stylesJoined.includes("https://x.com/author/status/42#ext-grad"));
  const rootStyle = post.render.styles[post.render.root.s];
  // Root forces margin:0, outline:none, border-bottom from wrapper, min-height instead of rigid height
  assert.ok(rootStyle.includes("outline:none"));
  assert.ok(rootStyle.includes("margin:0"));
  assert.ok(rootStyle.includes("border-bottom:1px solid rgb(56, 68, 77)"));
  assert.ok(rootStyle.includes("min-height:220px"));
  // Noise suppression: no transform-origin when transform:none, no border-top-color when border-top-style:none
  assert.ok(!stylesJoined.includes("transform-origin:"));
  assert.ok(!stylesJoined.includes("border-top-color:"));
  // Button overrides UA text-align:center -> start
  assert.ok(stylesJoined.includes("text-align:start"));
  // Thread vertical spacer gets min-height:60px instead of rigid height:60px
  assert.ok(stylesJoined.includes("min-height:60px"));
  // Author name inside flex-row does NOT freeze width:88px
  assert.ok(!stylesJoined.includes("width:88px"));
  // Mention blue preserved, href stripped
  assert.ok(stylesJoined.includes("color:rgb(29, 155, 240)"));

  const treeJson = JSON.stringify(post.render.root);
  assert.ok(!treeJson.includes("alert(1)"));
  assert.ok(!treeJson.includes("hover"));
  assert.ok(!treeJson.includes("hidden"));
  assert.ok(!treeJson.includes("floating-badge"));
  assert.ok(!treeJson.includes("hidden-dup.png"));
  assert.ok(!treeJson.includes("https://x.com/target"));
  assert.ok(!treeJson.includes("pbs.twimg.com.outside.test"));
  // Shadow DOM + slot content preserved
  assert.ok(treeJson.includes("译文:"));
  assert.ok(treeJson.includes("你好世界"));
  // Video live frame captured
  assert.ok(treeJson.includes("data:image/jpeg;base64,/9j/4AAQ"));
  // Main photo marked m:1
  assert.match(treeJson, /"m":1,"a":\{"src":"https:\/\/pbs\.twimg\.com\/media\/main\.png"/);
  // Embedded quote marked q:1
  assert.match(treeJson, /"q":1/);
  // Pseudo element recorded
  assert.equal(post.render.pseudos.length, 1);
  assert.equal(post.render.pseudos[0][1], "before");
  assert.ok(post.render.styles[post.render.pseudos[0][2]].includes('content:"·"'));
});

test("post-render faithful mode scopes CSS, rasterizes *.twimg.com SVG emoji, loads fonts gracefully, strips XSS, replaces reloaded quotes, and renders extraTranslation", async () => {
  const { doc, FakeElement } = createFakeDom("https://x.com/home");
  const requests = [];
  const canvasOps = [];
  let lastSvgDataUrl = "";
  const fontEntries = new Map(Array.from({ length: 48 }, (_, i) => [String(i), null]));
  const fontCache = {
    match: async () => new Response("stale HTML response"),
    put: async (key, response) => fontEntries.set(key, response),
    keys: async () => [...fontEntries.keys()],
    delete: async key => fontEntries.delete(key)
  };
  const woff2Bytes = Buffer.concat([Buffer.from("wOF2"), Buffer.from([0, 1, 2, 3])]);
  const pngBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);

  const docCreate = doc.createElement.bind(doc);
  doc.createElement = (tag) => {
    const el = docCreate(tag);
    if (tag === "canvas") {
      el.width = 0;
      el.height = 0;
      el.getContext = () => ({
        fillStyle: "",
        fillRect(x, y, w, h) { canvasOps.push({ type: "fillRect", fillStyle: this.fillStyle, x, y, w, h }); },
        drawImage(img, x, y, w, h) { canvasOps.push({ type: "drawImage", src: img.src, x, y, w, h }); }
      });
      el.toDataURL = () => "data:image/png;base64,RASTERIZEDSVG";
      el.toBlob = (cb) => cb(new Blob([pngBytes], { type: "image/png" }));
    }
    if (tag === "main") {
      el.getBoundingClientRect = () => ({ width: 598, height: 320 });
    }
    return el;
  };

  class FakeImage {
    set src(val) {
      this._src = val;
      if (val.startsWith("data:image/svg+xml;charset=utf-8,")) lastSvgDataUrl = val;
      this.naturalWidth = val.includes("svg") ? 36 : 80;
      this.naturalHeight = val.includes("svg") ? 36 : 80;
      queueMicrotask(() => this.onload?.());
    }
    get src() { return this._src; }
  }

  function serializeFakeXml(node) {
    if (node.nodeType === 3) return node.nodeValue.replace(/&/g, "&amp;").replace(/</g, "&lt;");
    const attrs = Array.from(node.attributesMap, ([k, v]) => ` ${k}="${String(v).replace(/"/g, "&quot;")}"`).join("");
    const styleStr = node.style?.cssText;
    const styleAttr = styleStr ? ` style="${styleStr.replace(/"/g, "&quot;")}"` : "";
    const children = node.childNodes.map(serializeFakeXml).join("");
    return `<${node.tagName}${attrs}${styleAttr}>${children}</${node.tagName}>`;
  }

  const fakeFetch = async (url) => {
    requests.push(url);
    if (url === "https://abs-0.twimg.com/fonts/chirp.woff2") {
      return { ok: true, blob: async () => new Blob([woff2Bytes]) };
    }
    if (url === "https://abs-0.twimg.com/emoji/v2/svg/1f44b.svg") {
      return {
        ok: true,
        blob: async () => new Blob(['<svg viewBox="0 0 36 36"><circle cx="18" cy="18" r="10"/></svg>'])
      };
    }
    if (url === "https://pbs.twimg.com/media/photo.png") {
      return { ok: true, blob: async () => new Blob([pngBytes]) };
    }
    return { ok: false, status: 404, blob: async () => new Blob([]) };
  };

  class FakeFileReader {
    readAsDataURL(blob) {
      blob.arrayBuffer().then((buf) => {
        const b64 = Buffer.from(buf).toString("base64");
        this.result = `data:${blob.type || "application/octet-stream"};base64,${b64}`;
        this.onload?.();
        this.onloadend?.();
      });
    }
  }

  const ctx = vm.createContext({
    document: doc,
    Image: FakeImage,
    XMLSerializer: class { serializeToString(node) { return serializeFakeXml(node); } },
    FileReader: FakeFileReader,
    fetch: fakeFetch,
    caches: { open: async () => fontCache }, Response,
    AbortController,
    DOMException,
    URL,
    Blob,
    Uint8Array,
    setTimeout,
    clearTimeout
  });
  vm.runInContext(readSource("post-render.js"), ctx);

  const snapshot = {
    theme: "dark",
    multi: true,
    background: "rgb(21, 32, 43)",
    dpr: 1,
    posts: [
      {
        id: "1",
        extraTranslation: "保留的译文",
        quoteReplaced: true,
        quote: {
          id: "99",
          render: {
            width: 500,
            background: "rgb(21, 32, 43)",
            styles: ["display:flex;flex-direction:column;width:500px;color:rgb(231, 233, 234)"],
            pseudos: [],
            defs: [],
            fonts: [],
            root: { t: "article", s: 0, c: [{ t: "div", c: ["Reloaded quote body"] }] }
          }
        },
        render: {
          width: 598,
          background: "rgb(21, 32, 43)",
          styles: [
            "display:flex;flex-direction:column;width:598px",
            'color:rgb(29, 155, 240);background-image:linear-gradient(#000,#111),url("https://pbs.twimg.com/media/photo.png"),url("https://evil.test/leak.png")',
            'content:"·";color:rgb(139, 152, 165)',
            'fill:url("#ext-star")'
          ],
          pseudos: [[1, "before", 2]],
          defs: [{ t: "symbol", n: 1, a: { id: "ext-star", viewBox: "0 0 10 10" }, c: [{ t: "path", n: 1, a: { d: "M0 0L10 10" } }] }],
          fonts: [
            { family: "TwitterChirp", src: "https://abs-0.twimg.com/fonts/chirp.woff2", weight: "400", style: "normal" },
            { family: "MissingFont", src: "https://abs.twimg.com/fonts/404.woff2", weight: "400", style: "normal" },
            { family: "EvilFont", src: "https://evil.test/bad.woff2", weight: "400", style: "normal" }
          ],
          root: {
            t: "article",
            s: 0,
            c: [
              { t: "script", c: ["xss()"] },
              { t: "a", a: { href: "javascript:alert(1)", onclick: "bad()" }, c: [{ t: "span", s: 1, p: 1, c: ["Post 1"] }] },
              { t: "img", a: { src: "https://abs-0.twimg.com/emoji/v2/svg/1f44b.svg", alt: "👋" } },
              { t: "svg", n: 1, a: { width: "16", height: "16" }, c: [{ t: "path", n: 1, s: 3, a: { fill: "url(https://evil.test/x#y) url(#ext-star)" } }, { t: "use", n: 1, a: { href: "#ext-star" } }] },
              { t: "div", q: 1, c: ["Stale truncated quote"] }
            ]
          }
        }
      },
      {
        id: "2",
        render: {
          width: 598,
          background: "rgb(21, 32, 43)",
          styles: ["display:flex;flex-direction:column;width:598px", 'fill:url("#ext-star")'],
          pseudos: [],
          defs: [{ t: "symbol", n: 1, a: { id: "ext-star", viewBox: "0 0 10 10" }, c: [{ t: "path", n: 1, a: { d: "M1 1L9 9" } }] }],
          fonts: [],
          root: {
            t: "article",
            s: 0,
            c: [
              { t: "div", c: ["Post 2"] },
              { t: "svg", n: 1, a: { width: "16", height: "16" }, c: [{ t: "path", n: 1, s: 1 }] }
            ]
          }
        }
      }
    ]
  };

  const result = await ctx.xShotRenderPostSnapshot(snapshot, new AbortController().signal);
  await new Promise(setImmediate);
  assert.equal(result.ok, true);
  assert.deepEqual([result.width, result.height], [598, 320]);
  assert.ok(!requests.some((u) => u.includes("evil.test")));
  assert.equal(fontEntries.size, 48);
  assert.equal(fontEntries.has("0"), false);
  assert.ok(fontEntries.get("https://abs-0.twimg.com/fonts/chirp.woff2") instanceof Response);
  assert.ok(requests.includes("https://abs-0.twimg.com/fonts/chirp.woff2"));
  assert.ok(requests.includes("https://abs-0.twimg.com/emoji/v2/svg/1f44b.svg"));
  assert.ok(requests.includes("https://pbs.twimg.com/media/photo.png"));

  const decodedSvg = decodeURIComponent(lastSvgDataUrl.replace("data:image/svg+xml;charset=utf-8,", ""));
  assert.ok(decodedSvg.includes('@font-face{font-family:"TwitterChirp"'));
  assert.ok(decodedSvg.includes("data:font/woff2;base64,"));
  assert.ok(decodedSvg.includes('#xshot [data-xshot-p="p0_1"]::before{content:"·";color:rgb(139, 152, 165)}'));
  assert.ok(decodedSvg.includes("data:image/png;base64,RASTERIZEDSVG"));
  assert.ok(decodedSvg.includes("Reloaded quote body"));
  assert.ok(!decodedSvg.includes("Stale truncated quote"));
  // Quote fit class ONLY on quote root, NOT on inner div
  assert.match(decodedSvg, /<article class="p0qs0 p0q-fit"><div[^>]*>Reloaded quote body<\/div>/);
  assert.ok(decodedSvg.includes("保留的译文"));
  assert.ok(!decodedSvg.includes("<script"));
  assert.ok(!decodedSvg.includes("xss()"));
  assert.ok(!decodedSvg.includes("javascript:"));
  assert.ok(!decodedSvg.includes("onclick"));
  assert.ok(!decodedSvg.includes("evil.test"));
  assert.ok(decodedSvg.includes('fill="none url(#p0_ext-star)"'));
  assert.ok(decodedSvg.includes('href="#p0_ext-star"'));
  assert.ok(decodedSvg.includes('id="p0_ext-star"'));
  assert.ok(decodedSvg.includes('id="p1_ext-star"'));
  assert.ok(decodedSvg.includes('fill:url("#p0_ext-star")'));
  assert.ok(decodedSvg.includes('fill:url("#p1_ext-star")'));
  assert.ok(decodedSvg.includes("#xshot .p0-divider{border-bottom:1px solid rgb(47, 51, 54);}"));
  const fillOp = canvasOps.find((op) => op.type === "fillRect");
  assert.ok(fillOp);
  assert.equal(fillOp.fillStyle, "rgb(21, 32, 43)");

  // Second render reuses cached Chirp font without refetching
  const requestsBeforeSecond = requests.length;
  const cachedResult = await ctx.xShotRenderPostSnapshot({ ...snapshot, dpr: 3 }, new AbortController().signal);
  assert.equal(cachedResult.ok, true);
  assert.deepEqual([cachedResult.width, cachedResult.height], [1794, 960]);
  const secondRequests = requests.slice(requestsBeforeSecond);
  assert.ok(!secondRequests.includes("https://abs-0.twimg.com/fonts/chirp.woff2"));
  assert.ok(decodeURIComponent(lastSvgDataUrl).includes('@font-face{font-family:"TwitterChirp"'));

  // Required photo (m: 1) failure throws; untrusted host never fetched
  await assert.rejects(
    () => ctx.xShotRenderPostSnapshot({
      theme: "light",
      posts: [{
        id: "bad",
        render: {
          width: 400,
          background: "rgb(255, 255, 255)",
          styles: [],
          pseudos: [],
          defs: [],
          fonts: [],
          root: {
            t: "article",
            c: [{ t: "img", m: 1, a: { src: "https://pbs.twimg.com.outside.test/bad.png" } }]
          }
        }
      }]
    }, new AbortController().signal),
    /无法加载帖子配图/
  );
});

test("background mergePostSnapshot and completePostSnapshot preserve render, quoteReplaced, and extraTranslation", async () => {
  const ctx = vm.createContext({
    chrome: {
      windows: { onFocusChanged: { addListener() {} }, onRemoved: { addListener() {} } },
      action: { onClicked: { addListener() {} } },
      commands: { onCommand: { addListener() {} } },
      runtime: { onMessage: { addListener() {} }, getURL: (n) => "chrome-extension://test/" + n },
      storage: { session: { get: async () => ({}), set: async () => {}, remove: async () => {} } },
      tabs: {
        onActivated: { addListener() {} },
        onRemoved: { addListener() {} },
        onDetached: { addListener() {} },
        onUpdated: { addListener() {} },
        create: async ({ url }) => { ctx.workUrl = url; return { id: 77 }; },
        get: async () => ({ url: ctx.workUrl }),
        remove: async () => {},
        sendMessage: async (_tabId, msg) => {
          if (msg.postId === "10" && msg.includeParents) {
            return {
              ok: true,
              posts: [
                { id: "9", text: "parent", needsLoad: false, render: { root: { t: "article", m: "parent-render" } } },
                {
                  id: "10", text: "work-focal", needsLoad: false,
                  render: { root: { t: "article", m: "work-focal-render" } },
                  quote: { id: "50", text: "full quote", needsLoad: false }
                }
              ]
            };
          }
          if (msg.postId === "50") {
            return {
              ok: true,
              posts: [{ id: "50", text: "full quote", needsLoad: false, render: { root: { t: "article", m: "reloaded-quote-render" } } }]
            };
          }
          return { ok: false };
        }
      }
    },
    AbortController,
    URL,
    performance,
    setTimeout,
    clearTimeout,
    importScripts: (name) => vm.runInContext(readSource(name), ctx)
  });
  vm.runInContext(readSource("background.js"), ctx);

  const originalSnapshot = {
    theme: "dark",
    background: "rgb(21, 32, 43)",
    posts: [{
      id: "10",
      text: "focal",
      translation: "原页面译文",
      needsLoad: false,
      reply: true,
      render: { root: { t: "article", m: "original-focal-render" } },
      quote: { id: "50", text: "short…", needsLoad: true }
    }]
  };

  const job = { id: "j1", tabId: 1, windowId: 1, url: "https://x.com/a/status/10", step: (fn) => fn() };
  const completed = await ctx.completePostSnapshot(job, { ids: ["10"], multi: false }, originalSnapshot);

  assert.equal(completed.posts.length, 2);
  assert.equal(completed.posts[0].render.root.m, "parent-render");
  assert.equal(completed.posts[1].render.root.m, "original-focal-render");
  assert.equal(completed.posts[1].quoteReplaced, true);
  assert.equal(completed.posts[1].quote.render.root.m, "reloaded-quote-render");

  const truncatedMerged = ctx.mergePostSnapshot(
    { id: "20", needsLoad: true, translation: "保留译文", render: { root: { m: "old" } } },
    { id: "20", needsLoad: false, text: "full", render: { root: { m: "new" } } }
  );
  assert.equal(truncatedMerged.render.root.m, "new");
  assert.equal(truncatedMerged.extraTranslation, "保留译文");
});

test("xShotLoadPost expands carousel into grid render without rAF and post-render falls back when render is absent", async () => {
  const { doc, getComputedStyle } = createFakeDom("https://x.com/author/status/88");
  const article = doc.createElement("article");
  article.setAttribute("data-testid", "tweet");
  article._rect = { width: 500, height: 240 };
  article._computed = { display: "flex", "flex-direction": "column", width: "500px", height: "240px" };

  const link = doc.createElement("a");
  link.setAttribute("href", "/author/status/88");
  const t = doc.createElement("time");
  t.textContent = "10:00";
  link.append(t);

  const body = doc.createElement("div");
  body.setAttribute("data-testid", "tweetText");
  body.textContent = "Carousel post";

  const scroller = doc.createElement("div");
  scroller.clientWidth = 400;
  scroller.scrollWidth = 800;
  scroller.scrollLeft = 0;
  scroller._rect = { left: 0, right: 400, top: 0, bottom: 200, width: 400, height: 200 };
  scroller._computed = { display: "flex", "overflow-x": "auto", width: "400px", height: "200px" };
  scroller.scrollTo = ({ left }) => { scroller.scrollLeft = left; };

  const p1 = doc.createElement("a");
  p1.setAttribute("href", "/author/status/88/photo/1");
  p1.getBoundingClientRect = () => ({ left: -scroller.scrollLeft, right: 400 - scroller.scrollLeft, top: 0, bottom: 200, width: 400, height: 200 });
  const img1 = doc.createElement("img");
  img1.setAttribute("src", "https://pbs.twimg.com/media/one.jpg");
  img1.complete = true;
  img1.naturalWidth = 400;
  img1.naturalHeight = 200;
  p1.append(img1);

  const p2 = doc.createElement("a");
  p2.setAttribute("href", "/author/status/88/photo/2");
  p2.getBoundingClientRect = () => ({ left: 400 - scroller.scrollLeft, right: 800 - scroller.scrollLeft, top: 0, bottom: 200, width: 400, height: 200 });
  const img2 = doc.createElement("img");
  img2.setAttribute("src", "https://pbs.twimg.com/media/two.jpg");
  img2.complete = true;
  img2.naturalWidth = 400;
  img2.naturalHeight = 200;
  p2.append(img2);

  scroller.append(p1, p2);
  article.append(link, body, scroller);
  doc.body.append(article);

  const ctx = vm.createContext({
    document: doc,
    window: { scrollY: 0, scrollX: 0, scrollTo() {} },
    location: { href: "https://x.com/author/status/88" },
    Node: { ELEMENT_NODE: 1, TEXT_NODE: 3, DOCUMENT_POSITION_FOLLOWING: 4 },
    URL,
    getComputedStyle,
    performance,
    MutationObserver: class { observe() {} disconnect() {} },
    setTimeout,
    clearTimeout,
    requestAnimationFrame: () => { throw new Error("rAF must not be called in work tab"); }
  });
  vm.runInContext(readSource("post-snapshot.js"), ctx);

  const loaded = await ctx.xShotLoadPost(article, new AbortController().signal);
  assert.equal(loaded.images.length, 2);
  assert.ok(loaded.render);
  const loadedJson = JSON.stringify(loaded.render.root);
  assert.ok(loadedJson.includes("https://pbs.twimg.com/media/one.jpg"));
  assert.ok(loadedJson.includes("https://pbs.twimg.com/media/two.jpg"));
  // Temporary gallery removed and original scroller display restored after capture
  assert.equal(scroller.style.display, "");
  assert.equal(article.children.length, 3);

  // hideMetrics strips engagement group from snapshot metrics and render tree
  const metricGroup = doc.createElement("div");
  metricGroup.setAttribute("role", "group");
  const likeBtn = doc.createElement("button");
  likeBtn.setAttribute("data-testid", "like");
  likeBtn.textContent = "99";
  metricGroup.append(likeBtn);
  article.append(metricGroup);
  ctx.xShotEngagementBars = (root) => root.querySelectorAll('[role="group"]');
  const normalPost = ctx.xShotReadPost(article);
  assert.equal(normalPost.metrics.length, 1);
  assert.ok(JSON.stringify(normalPost.render.root).includes("99"));
  const hiddenPost = ctx.xShotReadPost(article, { hideMetrics: true });
  assert.deepEqual([...hiddenPost.metrics], []);
  assert.ok(!JSON.stringify(hiddenPost.render.root).includes("99"));
  metricGroup.remove();

  // cardPadding wraps faithful sheet with 20px outer padding and card frame
  const pngBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
  const { doc: pDoc } = createFakeDom("https://x.com/home");
  let paddedSvg = "";
  const pDocCreate = pDoc.createElement.bind(pDoc);
  pDoc.createElement = (tag) => {
    const el = pDocCreate(tag);
    if (tag === "canvas") {
      el.getContext = () => ({ drawImage() {}, fillRect() {} });
      el.toBlob = (cb) => cb(new Blob([pngBytes], { type: "image/png" }));
    }
    if (tag === "main") el.getBoundingClientRect = () => ({ width: 540, height: 240 });
    return el;
  };
  const pCtx = vm.createContext({
    document: pDoc,
    Image: class {
      set src(v) { if (v.startsWith("data:image/svg+xml")) paddedSvg = v; queueMicrotask(() => this.onload?.()); }
    },
    XMLSerializer: class { serializeToString(n) { return ser(n); } },
    FileReader: class {},
    fetch: async () => { throw new Error("unexpected fetch"); },
    AbortController, URL, Blob, setTimeout, clearTimeout
  });
  vm.runInContext(readSource("post-render.js"), pCtx);
  const paddedRes = await pCtx.xShotRenderPostSnapshot({
    theme: "dark",
    cardPadding: true,
    background: "rgb(0, 0, 0)",
    posts: [{
      id: "1",
      render: { width: 500, background: "rgb(0, 0, 0)", styles: ["width:500px"], pseudos: [], defs: [], fonts: [],
        root: { t: "article", s: 0, c: [{ t: "div", c: ["Padded post"] }] } }
    }]
  }, new AbortController().signal);
  assert.equal(paddedRes.ok, true);
  assert.deepEqual([paddedRes.width, paddedRes.height], [1080, 480]);
  const paddedDecoded = decodeURIComponent(paddedSvg);
  assert.ok(paddedDecoded.includes("padding:20px"));
  assert.ok(paddedDecoded.includes("width:540px"));
  assert.ok(paddedDecoded.includes("x-shot-card-frame"));

  // Legacy share-card fallback when render is missing & hideMetrics hides share metrics
  const { doc: rDoc } = createFakeDom("https://x.com/home");
  let svgOut = "";
  const rDocCreate = rDoc.createElement.bind(rDoc);
  rDoc.createElement = (tag) => {
    const el = rDocCreate(tag);
    if (tag === "canvas") {
      el.getContext = () => ({ drawImage() {}, fillRect() {} });
      el.toBlob = (cb) => cb(new Blob([pngBytes], { type: "image/png" }));
    }
    if (tag === "main") el.getBoundingClientRect = () => ({ width: 640, height: 240 });
    return el;
  };
  function ser(node) {
    if (node.nodeType === 3) return node.nodeValue;
    const attrs = Array.from(node.attributesMap, ([k, v]) => ` ${k}="${v}"`).join("");
    return `<${node.tagName}${attrs}>${node.childNodes.map(ser).join("")}</${node.tagName}>`;
  }
  const rCtx = vm.createContext({
    document: rDoc,
    Image: class {
      set src(v) { if (v.startsWith("data:image/svg+xml")) svgOut = v; queueMicrotask(() => this.onload?.()); }
    },
    XMLSerializer: class { serializeToString(n) { return ser(n); } },
    FileReader: class {},
    fetch: async () => { throw new Error("unexpected fetch"); },
    AbortController,
    URL,
    Blob,
    setTimeout,
    clearTimeout
  });
  vm.runInContext(readSource("post-render.js"), rCtx);
  const legacyResult = await rCtx.xShotRenderPostSnapshot({
    theme: "light",
    hideMetrics: true,
    dpr: 1,
    posts: [{ id: "1", name: "User", handle: "@u", text: "Legacy card", metrics: [{ label: "like", value: "5" }], images: [] }]
  }, new AbortController().signal);
  assert.equal(legacyResult.ok, true);
  assert.deepEqual([legacyResult.width, legacyResult.height], [640, 240]);
  const legacySvg = decodeURIComponent(svgOut);
  assert.ok(legacySvg.includes("x-shot-share-sheet"));
  assert.ok(!legacySvg.includes('<div class="x-shot-share-metrics"'));
  assert.ok(!legacySvg.includes("喜欢"));
});

test("dom-shared hides detail-page views and stats rows while keeping timestamps, and post-snapshot handles srcset, ALT badges, and UA border resets", () => {
  const { doc, getComputedStyle } = createFakeDom("https://x.com/author/status/42");
  const article = doc.createElement("article");
  article.setAttribute("data-testid", "tweet");
  article._rect = { width: 598, height: 300 };
  article._computed = { display: "flex", "flex-direction": "column", width: "598px", height: "300px" };

  const body = doc.createElement("div");
  body.setAttribute("data-testid", "tweetText");
  body.textContent = "Detail post body";

  // Detail timestamp row with inline dot + Views counter
  const metaRow = doc.createElement("div");
  const timeLink = doc.createElement("a");
  timeLink.setAttribute("href", "/author/status/42");
  const timeEl = doc.createElement("time");
  timeEl.textContent = "10:00 PM · Dec 27, 2026";
  timeLink.append(timeEl);
  const dotSep = doc.createElement("span");
  dotSep.textContent = "·";
  const viewsLink = doc.createElement("a");
  viewsLink.setAttribute("href", "/author/status/42/analytics");
  viewsLink.textContent = "1.5K Views";
  metaRow.append(timeLink, dotSep, viewsLink);

  // Standalone detail stats row (Reposts / Quotes / Likes)
  const statsRow = doc.createElement("div");
  const rtLink = doc.createElement("a");
  rtLink.setAttribute("href", "/author/status/42/retweets");
  rtLink.textContent = "12 Reposts";
  const qLink = doc.createElement("a");
  qLink.setAttribute("href", "/author/status/42/quotes");
  qLink.textContent = "3 Quotes";
  statsRow.append(rtLink, qLink);

  // Primary action bar
  const group = doc.createElement("div");
  group.setAttribute("role", "group");
  const likeBtn = doc.createElement("button");
  likeBtn.setAttribute("data-testid", "like");
  likeBtn.textContent = "99";
  group.append(likeBtn);

  // 5-photo grid where photos carry ALT badges
  const grid = doc.createElement("div");
  grid._computed = { display: "grid" };
  grid.clientWidth = 500;
  grid.scrollWidth = 500;
  for (let i = 1; i <= 5; i++) {
    const a = doc.createElement("a");
    a.setAttribute("href", `/author/status/42/photo/${i}`);
    const img = doc.createElement("img");
    img.setAttribute("srcset", `https://pbs.twimg.com/media/p${i}?name=small 360w, https://pbs.twimg.com/media/p${i}?name=large 1200w`);
    img.complete = true;
    img.naturalWidth = 1200;
    img.naturalHeight = 900;
    const altBtn = doc.createElement("button");
    altBtn.textContent = "ALT";
    a.append(img, altBtn);
    grid.append(a);
  }

  article.append(body, metaRow, statsRow, group, grid);
  doc.body.append(article);

  const ctx = vm.createContext({
    document: doc,
    location: { href: "https://x.com/author/status/42" },
    Node: { ELEMENT_NODE: 1, TEXT_NODE: 3, DOCUMENT_POSITION_FOLLOWING: 4 },
    URL,
    getComputedStyle,
    performance
  });
  vm.runInContext(readSource("dom-shared.js"), ctx);
  vm.runInContext(readSource("post-snapshot.js"), ctx);

  // xShotEngagementBars catches group, statsRow, viewsLink, and separator dot, while preserving timeLink!
  const hidden = ctx.xShotEngagementBars(article);
  assert.ok(hidden.includes(group));
  assert.ok(hidden.includes(statsRow));
  assert.ok(hidden.includes(viewsLink));
  assert.ok(hidden.includes(dotSep));
  assert.ok(!hidden.includes(metaRow));
  assert.ok(!hidden.includes(timeLink));

  // xShotLargePhotoGrid tolerates ALT badges and srcset picks highest resolution (1200w)
  const items = ctx.xShotLargePhotoGrid(grid.children[0]);
  assert.equal(items.length, 5);
  assert.equal(items[0].src, "https://pbs.twimg.com/media/p1?name=large");

  // hideMetrics snapshot keeps timestamp & body, drops statsRow, viewsLink, dotSep, and group
  const post = ctx.xShotReadPost(article, { hideMetrics: true });
  const serialized = JSON.stringify(post.render.root);
  assert.ok(serialized.includes("10:00 PM · Dec 27, 2026"));
  assert.ok(serialized.includes("Detail post body"));
  assert.ok(!serialized.includes("1.5K Views"));
  assert.ok(!serialized.includes("12 Reposts"));
  assert.ok(!serialized.includes("99"));
});

test("post-render uses minimal SVG percent-encoding, parallel createImageBitmap validation, and multi-format output", async () => {
  const { doc } = createFakeDom("https://x.com/home");
  let capturedSvgUrl = "";
  let bitmapValidated = 0;
  let bitmapClosed = 0;
  const pngBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
  const docCreate = doc.createElement.bind(doc);
  doc.createElement = (tag) => {
    const el = docCreate(tag);
    if (tag === "canvas") {
      el.getContext = () => ({ fillRect() {}, drawImage() {} });
      el.toBlob = (cb, mime) => cb(new Blob([pngBytes], { type: mime || "image/png" }));
    }
    if (tag === "main") el.getBoundingClientRect = () => ({ width: 500, height: 200 });
    return el;
  };
  function ser(node) {
    if (node.nodeType === 3) return node.nodeValue;
    const attrs = Array.from(node.attributesMap, ([k, v]) => ` ${k}="${v}"`).join("");
    return `<${node.tagName}${attrs}>${node.childNodes.map(ser).join("")}</${node.tagName}>`;
  }
  class FakeFileReader {
    readAsDataURL(blob) {
      blob.arrayBuffer().then((buf) => {
        this.result = `data:${blob.type};base64,${Buffer.from(buf).toString("base64")}`;
        this.onload?.();
        this.onloadend?.();
      });
    }
  }
  const ctx = vm.createContext({
    document: doc,
    Image: class {
      set src(v) {
        if (v.startsWith("data:image/svg+xml")) capturedSvgUrl = v;
        else throw new Error("faithful mode should validate via createImageBitmap instead of Image");
        queueMicrotask(() => this.onload?.());
      }
    },
    createImageBitmap: async () => {
      bitmapValidated += 1;
      return { width: 100, height: 80, close() { bitmapClosed += 1; } };
    },
    XMLSerializer: class { serializeToString(n) { return ser(n); } },
    FileReader: FakeFileReader,
    fetch: async () => ({ ok: true, blob: async () => new Blob([pngBytes]) }),
    AbortController, DOMException, URL, Blob, Uint8Array, setTimeout, clearTimeout
  });
  vm.runInContext(readSource("post-render.js"), ctx);

  const res = await ctx.xShotRenderPostSnapshot(
    {
      theme: "light",
      dpr: 1,
      posts: [{
        id: "1",
        render: {
          width: 500,
          background: "rgb(255, 255, 255)",
          styles: ["width:500px"],
          pseudos: [],
          defs: [],
          fonts: [],
          root: { t: "article", s: 0, c: [{ t: "img", m: 1, a: { src: "https://pbs.twimg.com/media/a.png" } }] }
        }
      }]
    },
    new AbortController().signal,
    undefined,
    { mimeType: "image/png", extraFormat: { mimeType: "image/webp", quality: 0.92 } }
  );

  assert.equal(bitmapValidated, 1);
  assert.equal(bitmapClosed, 1);
  // Base64 characters (+, /, =) inside the SVG data URL are NOT expanded to %2B/%2F/%3D.
  assert.ok(capturedSvgUrl.includes("data:image/png;base64,iVBORw0KGgoAAAAA"));
  assert.ok(!capturedSvgUrl.includes("%3D"));
  assert.ok(decodeURIComponent(capturedSvgUrl).includes("data:image/png;base64,iVBORw0KGgoAAAAA"));
  assert.equal(res.blob.type, "image/png");
  assert.equal(res.downloadBlob.type, "image/webp");
});

test("post-render retries transient failures and 403 credentials, refuses 404/redirect retries, falls back from createImageBitmap, and retries SVG full encoding", async () => {
  const { doc } = createFakeDom("https://x.com/home");
  const pngBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
  const docCreate = doc.createElement.bind(doc);
  doc.createElement = (tag) => {
    const el = docCreate(tag);
    if (tag === "canvas") {
      el.getContext = () => ({ fillRect() {}, drawImage() {} });
      el.toBlob = (cb, mime) => cb(new Blob([pngBytes], { type: mime || "image/png" }));
    }
    if (tag === "main") el.getBoundingClientRect = () => ({ width: 500, height: 200 });
    return el;
  };
  function ser(node) {
    if (node.nodeType === 3) return node.nodeValue;
    const attrs = Array.from(node.attributesMap, ([k, v]) => ` ${k}="${v}"`).join("");
    return `<${node.tagName}${attrs}>${node.childNodes.map(ser).join("")}</${node.tagName}>`;
  }
  class FakeFileReader {
    readAsDataURL(blob) {
      blob.arrayBuffer().then((buf) => {
        this.result = `data:${blob.type};base64,${Buffer.from(buf).toString("base64")}`;
        this.onload?.();
        this.onloadend?.();
      });
    }
  }

  const fetchCalls = [];
  const svgAttempts = [];
  let imageFallbackCalls = 0;

  const fakeFetch = async (url, init) => {
    fetchCalls.push({ url, credentials: init.credentials, redirect: init.redirect });
    if (url.includes("flaky.png")) {
      const count = fetchCalls.filter((c) => c.url === url).length;
      if (count === 1) throw new TypeError("network hiccup");
      if (count === 2) return { ok: false, status: 503, type: "basic", blob: async () => new Blob([]) };
      return { ok: true, status: 200, type: "basic", blob: async () => new Blob([pngBytes]) };
    }
    if (url.includes("auth.png")) {
      if (init.credentials === "omit") return { ok: false, status: 403, type: "basic", blob: async () => new Blob([]) };
      return { ok: true, status: 200, type: "basic", blob: async () => new Blob([pngBytes]) };
    }
    if (url.includes("missing.png")) {
      return { ok: false, status: 404, type: "basic", blob: async () => new Blob([]) };
    }
    if (url.includes("redir.png")) {
      return { ok: false, status: 0, type: "opaqueredirect", blob: async () => new Blob([]) };
    }
    return { ok: true, status: 200, type: "basic", blob: async () => new Blob([pngBytes]) };
  };

  const ctx = vm.createContext({
    document: doc,
    Image: class {
      set src(v) {
        if (v.startsWith("data:image/svg+xml")) {
          svgAttempts.push(v);
          if (svgAttempts.length === 1) {
            queueMicrotask(() => this.onerror?.());
            return;
          }
        } else {
          imageFallbackCalls += 1;
        }
        this.naturalWidth = 100;
        this.naturalHeight = 80;
        queueMicrotask(() => this.onload?.());
      }
    },
    createImageBitmap: async () => { throw new Error("unsupported bitmap format"); },
    XMLSerializer: class { serializeToString(n) { return ser(n); } },
    FileReader: FakeFileReader,
    fetch: fakeFetch,
    AbortController, DOMException, URL, Blob, Uint8Array, setTimeout, clearTimeout
  });
  vm.runInContext(readSource("post-render.js"), ctx);

  // Success path: flaky (TypeError -> 503 -> 200), auth (403 omit -> 200 include),
  // createImageBitmap rejected -> Image fallback, SVG compact fails -> full encodeURIComponent succeeds.
  const okRes = await ctx.xShotRenderPostSnapshot({
    theme: "light",
    dpr: 1,
    posts: [{
      id: "1",
      render: {
        width: 500,
        background: "rgb(255, 255, 255)",
        styles: ["width:500px"],
        pseudos: [],
        defs: [],
        fonts: [],
        root: {
          t: "article",
          s: 0,
          c: [
            { t: "div", c: ["你好 ? 'world'"] },
            { t: "img", m: 1, a: { src: "https://pbs.twimg.com/media/flaky.png" } },
            { t: "img", m: 1, a: { src: "https://pbs.twimg.com/media/auth.png" } }
          ]
        }
      }
    }]
  }, new AbortController().signal);
  assert.equal(okRes.ok, true);
  assert.equal(fetchCalls.filter((c) => c.url.includes("flaky.png")).length, 3);
  const authCalls = fetchCalls.filter((c) => c.url.includes("auth.png"));
  assert.deepEqual(authCalls.map((c) => c.credentials), ["omit", "include"]);
  assert.ok(fetchCalls.every((c) => c.redirect === "manual"));
  assert.equal(imageFallbackCalls, 2);
  assert.equal(svgAttempts.length, 2);
  assert.ok(svgAttempts[0].includes("%E4%BD%A0%E5%A5%BD")); // Chinese encoded
  assert.ok(svgAttempts[0].includes("%3F")); // ? encoded
  assert.ok(svgAttempts[0].includes("%27")); // ' encoded
  assert.ok(svgAttempts[0].includes("data:image/png;base64,iVBORw0KGgoAAAAA")); // Base64 compact
  assert.ok(svgAttempts[1].includes("%3D") || svgAttempts[1].includes("%2B") || svgAttempts[1].includes("%2F") || svgAttempts[1].includes("%3A"));

  // 404 must NOT retry and includes HTTP 404 diagnostic
  fetchCalls.length = 0;
  await assert.rejects(
    () => ctx.xShotRenderPostSnapshot({
      theme: "light",
      dpr: 1,
      posts: [{ id: "1", render: { width: 500, background: "rgb(255,255,255)", styles: [], pseudos: [], defs: [], fonts: [],
        root: { t: "article", c: [{ t: "img", m: 1, a: { src: "https://pbs.twimg.com/media/missing.png" } }] } } }]
    }, new AbortController().signal),
    /无法加载帖子配图（HTTP 404）/
  );
  assert.equal(fetchCalls.length, 1);

  // opaqueredirect must NOT retry and reports redirect rejection
  fetchCalls.length = 0;
  await assert.rejects(
    () => ctx.xShotRenderPostSnapshot({
      theme: "light",
      dpr: 1,
      posts: [{ id: "1", render: { width: 500, background: "rgb(255,255,255)", styles: [], pseudos: [], defs: [], fonts: [],
        root: { t: "article", c: [{ t: "img", m: 1, a: { src: "https://pbs.twimg.com/media/redir.png" } }] } } }]
    }, new AbortController().signal),
    /无法加载帖子配图（已拒绝重定向）/
  );
  assert.equal(fetchCalls.length, 1);
});

test("post-snapshot avoids needsLoad false positives for decoded posterless video and polls, and skips m:1 on hidden photo imgs", () => {
  const { doc, getComputedStyle } = createFakeDom("https://x.com/author/status/42");
  const makePost = (id) => {
    const a = doc.createElement("article");
    a.setAttribute("data-testid", "tweet");
    a._rect = { width: 500, height: 240 };
    a._computed = { display: "flex", "flex-direction": "column", width: "500px", height: "240px" };
    const link = doc.createElement("a");
    link.setAttribute("href", `/author/status/${id}`);
    const t = doc.createElement("time");
    t.textContent = "10:00";
    link.append(t);
    a.append(link);
    return a;
  };

  // 1. Posterless video with ready frame
  const videoPost = makePost("101");
  const video = doc.createElement("video");
  video.readyState = 2;
  video.videoWidth = 640;
  video.videoHeight = 360;
  videoPost.append(video);

  // 2. Poll-only post with visible radiogroup text
  const pollPost = makePost("102");
  const poll = doc.createElement("div");
  poll.setAttribute("data-testid", "cardPoll");
  poll.textContent = "Yes 60% / No 40%";
  pollPost.append(poll);

  // 3. Hidden zero-rect img inside tweetPhoto must NOT receive m:1
  const hiddenImgPost = makePost("103");
  const body = doc.createElement("div");
  body.setAttribute("data-testid", "tweetText");
  body.textContent = "Text with hidden dup";
  const photoWrap = doc.createElement("div");
  photoWrap.setAttribute("data-testid", "tweetPhoto");
  const zeroImg = doc.createElement("img");
  zeroImg.setAttribute("src", "https://pbs.twimg.com/media/hidden.png");
  zeroImg._clientRects = [];
  photoWrap.append(zeroImg);
  hiddenImgPost.append(body, photoWrap);

  doc.body.append(videoPost, pollPost, hiddenImgPost);
  const ctx = vm.createContext({
    document: doc,
    location: { href: "https://x.com/author/status/42" },
    Node: { ELEMENT_NODE: 1, TEXT_NODE: 3, DOCUMENT_POSITION_FOLLOWING: 4 },
    URL,
    getComputedStyle,
    performance
  });
  vm.runInContext(readSource("dom-shared.js"), ctx);
  vm.runInContext(readSource("post-snapshot.js"), ctx);

  assert.equal(ctx.xShotReadPost(videoPost).needsLoad, false);
  assert.equal(ctx.xShotReadPost(pollPost).needsLoad, false);
  const snap = ctx.xShotReadPost(hiddenImgPost);
  assert.ok(!JSON.stringify(snap.render.root).includes('"m":1'));
});

test("XDS empty overlay photo links, Shadow DOM media, bleed-padded lazy carousels, and empty data-post-avatar spacer snapshot cleanly", async () => {
  const { doc, getComputedStyle } = createFakeDom("https://x.com/U_KAyano/status/2137734005063815542");

  const makeXdsSlide = ({ href, src, left, width, height, shadow = false, lazy = false, mounted = true }) => {
    const slide = doc.createElement("div");
    slide.setAttribute("class", "border-normal");
    slide._rect = { left, top: 0, right: left + width, bottom: height, width, height };
    slide._computed = { display: "block", width: `${width}px`, height: `${height}px` };

    const inner = doc.createElement("div");
    inner._rect = slide._rect;
    const linkBox = doc.createElement("div");
    linkBox._rect = slide._rect;

    if (mounted) {
      const img = doc.createElement("img");
      img.setAttribute("src", src);
      img.setAttribute("alt", "图像");
      if (lazy) {
        img.setAttribute("loading", "lazy");
        img.loading = "lazy";
        img.complete = false;
        img.naturalWidth = 0;
        img.naturalHeight = 0;
      } else {
        img.complete = true;
        img.naturalWidth = Math.round(width);
        img.naturalHeight = Math.round(height);
      }
      img._rect = slide._rect;
      if (shadow) {
        const sr = linkBox.attachShadow({ mode: "open" });
        sr.append(img);
      } else {
        linkBox.append(img);
      }
    }

    // Empty overlay sibling anchor (XDS structure: <a> does NOT wrap <img>)
    const overlayLink = doc.createElement("a");
    overlayLink.setAttribute("href", href);
    overlayLink._rect = slide._rect;
    linkBox.append(overlayLink);
    inner.append(linkBox);
    slide.append(inner);
    return { slide, linkBox };
  };

  const makeScroller = ({ width, height, pad, gap, slides }) => {
    const scroller = doc.createElement("div");
    const last = slides.at(-1).slide._rect;
    scroller.clientWidth = width;
    scroller.offsetWidth = width;
    scroller.clientLeft = 0;
    scroller.scrollLeft = 0;
    scroller.scrollWidth = last.right + pad;
    scroller._rect = { left: 0, top: 0, right: width, bottom: height, width, height };
    scroller._computed = {
      display: "flex",
      "overflow-x": "auto",
      "overflow-y": "hidden",
      "column-gap": `${gap}px`,
      "padding-left": `${pad}px`,
      "padding-right": `${pad}px`,
      width: `${width}px`,
      height: `${height}px`
    };
    scroller.scrollTo = ({ left }) => { scroller.scrollLeft = left; };
    for (const s of slides) scroller.append(s.slide);
    return scroller;
  };

  const focal = doc.createElement("article");
  focal._rect = { left: 0, top: 0, right: 598, bottom: 900, width: 598, height: 900 };
  focal._computed = { display: "flex", "flex-direction": "column", width: "598px", height: "900px" };

  // Empty XDS avatar spacer followed by real profile <img>
  const emptyAvatar = doc.createElement("div");
  emptyAvatar.setAttribute("data-post-avatar", "true");
  const avatarSpacer = doc.createElement("div");
  emptyAvatar.append(avatarSpacer);
  const avatarWrap = doc.createElement("div");
  avatarWrap.setAttribute("class", "x-avatar");
  const avatarImg = doc.createElement("img");
  const avatarUrl = "https://pbs.twimg.com/profile_images/1937152063168712705/7Vm6qgcd_normal.jpg";
  avatarImg.setAttribute("src", avatarUrl);
  avatarImg.setAttribute("alt", "@U_KAyano");
  avatarImg.complete = true;
  avatarImg.naturalWidth = 40;
  avatarImg.naturalHeight = 40;
  avatarWrap.append(avatarImg);

  const focalBody = doc.createElement("div");
  focalBody.setAttribute("dir", "auto");
  focalBody.setAttribute("class", "whitespace-pre-wrap");
  focalBody.textContent = "設営完了、シャッター開放しました！";

  const focalPermalink = doc.createElement("a");
  focalPermalink.setAttribute("href", "/U_KAyano/status/2137734005063815542");
  const focalTime = doc.createElement("time");
  focalTime.textContent = "10:14 · 2026年12月29日";
  focalPermalink.append(focalTime);

  const focalUrls = [
    "https://pbs.twimg.com/media/focal1?format=jpg&name=large",
    "https://pbs.twimg.com/media/focal2?format=jpg&name=large"
  ];
  const focalSlides = [
    makeXdsSlide({ href: "/U_KAyano/status/2137734005063815542/photo/1", src: focalUrls[0], left: 16, width: 432, height: 384, shadow: false, lazy: false }),
    makeXdsSlide({ href: "/U_KAyano/status/2137734005063815542/photo/2", src: focalUrls[1], left: 452, width: 452, height: 384, shadow: true, lazy: true })
  ];
  const focalWrap = doc.createElement("div");
  const focalScroller = makeScroller({ width: 598, height: 389, pad: 16, gap: 4, slides: focalSlides });
  focalWrap.append(focalScroller);

  // Quoted tweet with 9 lazy Shadow-DOM photos
  const quoteFrame = doc.createElement("div");
  quoteFrame.setAttribute("data-slot", "embedded-tweet-frame");
  quoteFrame.setAttribute("role", "link");
  quoteFrame.setAttribute("data-href", "/U_KAyano/status/2136437083233517922");
  quoteFrame._rect = { left: 0, top: 0, right: 565, bottom: 450, width: 565, height: 450 };

  const quotedArticle = doc.createElement("article");
  quotedArticle._rect = { left: 0, top: 0, right: 565, bottom: 450, width: 565, height: 450 };
  const quotedBody = doc.createElement("div");
  quotedBody.setAttribute("dir", "auto");
  quotedBody.setAttribute("class", "whitespace-pre-wrap");
  quotedBody.textContent = "C109 のお品書きです！";

  const quotedUrls = Array.from({ length: 9 }, (_, i) => `https://pbs.twimg.com/media/q${i + 1}?format=jpg&name=large`);
  const quotedSlides = quotedUrls.map((src, i) => makeXdsSlide({
    href: `/U_KAyano/status/2136437083233517922/photo/${i + 1}`,
    src,
    left: 12 + i * 254,
    width: 250,
    height: 356,
    shadow: true,
    lazy: true
  }));
  const quotedWrap = doc.createElement("div");
  const quotedScroller = makeScroller({ width: 565, height: 361, pad: 12, gap: 4, slides: quotedSlides });
  quotedWrap.append(quotedScroller);
  quotedArticle.append(quotedBody, quotedWrap);
  quoteFrame.append(quotedArticle);

  focal.append(emptyAvatar, avatarWrap, focalBody, focalWrap, quoteFrame, focalPermalink);

  // Unmounted XDS carousel must still report needsLoad=true until the missing slide mounts on scroll
  const partialArticle = doc.createElement("article");
  partialArticle._rect = { left: 0, top: 0, right: 598, bottom: 400, width: 598, height: 400 };
  const partialLink = doc.createElement("a");
  partialLink.setAttribute("href", "/U_KAyano/status/300");
  const partialTime = doc.createElement("time");
  partialTime.textContent = "12:00";
  partialLink.append(partialTime);
  const partialSlides = [
    makeXdsSlide({ href: "/U_KAyano/status/300/photo/1", src: "https://pbs.twimg.com/media/part1?format=jpg&name=large", left: 16, width: 400, height: 300 }),
    makeXdsSlide({ href: "/U_KAyano/status/300/photo/2", src: "https://pbs.twimg.com/media/part2?format=jpg&name=large", left: 420, width: 400, height: 300, mounted: false })
  ];
  const partialScroller = makeScroller({ width: 598, height: 304, pad: 16, gap: 4, slides: partialSlides });
  partialScroller.scrollTo = ({ left }) => {
    partialScroller.scrollLeft = left;
    if (left > 0 && !partialSlides[1].linkBox.shadowRoot) {
      const sr = partialSlides[1].linkBox.attachShadow({ mode: "open" });
      const mountedImg = doc.createElement("img");
      mountedImg.setAttribute("src", "https://pbs.twimg.com/media/part2?format=jpg&name=large");
      mountedImg.complete = true;
      mountedImg.naturalWidth = 400;
      mountedImg.naturalHeight = 300;
      mountedImg._rect = partialSlides[1].slide._rect;
      sr.append(mountedImg);
    }
  };
  partialArticle.append(partialLink, partialScroller);

  doc.body.append(focal, partialArticle);

  const ctx = vm.createContext({
    document: doc,
    window: { scrollY: 0, scrollX: 0, scrollTo() {} },
    location: { href: "https://x.com/U_KAyano/status/2137734005063815542" },
    Node: { ELEMENT_NODE: 1, TEXT_NODE: 3, DOCUMENT_POSITION_FOLLOWING: 4 },
    URL,
    getComputedStyle,
    performance,
    MutationObserver: class { observe() {} disconnect() {} },
    setTimeout,
    clearTimeout,
    requestAnimationFrame: () => { throw new Error("rAF must not be called"); }
  });
  vm.runInContext(readSource("dom-shared.js"), ctx);
  vm.runInContext(readSource("post-snapshot.js"), ctx);

  const post = ctx.xShotReadPost(focal);
  assert.equal(post.avatar, avatarUrl);
  assert.equal(post.needsLoad, false);
  assert.equal(post.quote.needsLoad, false);
  assert.deepEqual([...post.images.map((i) => i.src)], focalUrls);
  assert.deepEqual([...post.quote.images.map((i) => i.src)], quotedUrls);

  const renderJson = JSON.stringify(post.render.root);
  for (const url of [...focalUrls, ...quotedUrls]) {
    assert.ok(renderJson.includes(url), `Missing rendered photo URL: ${url}`);
  }

  const partialBefore = ctx.xShotReadPost(partialArticle);
  assert.equal(partialBefore.needsLoad, true);
  assert.equal(partialBefore.images.length, 1);

  const partialAfter = await ctx.xShotLoadPost(partialArticle, new AbortController().signal);
  assert.equal(partialAfter.needsLoad, false);
  assert.deepEqual([...partialAfter.images.map((i) => i.src)], [
    "https://pbs.twimg.com/media/part1?format=jpg&name=large",
    "https://pbs.twimg.com/media/part2?format=jpg&name=large"
  ]);
  const partialRenderJson = JSON.stringify(partialAfter.render.root);
  assert.ok(partialRenderJson.includes("part1?format=jpg&name=large"));
  assert.ok(partialRenderJson.includes("part2?format=jpg&name=large"));
});

test("post-render bounds in-flight fetch plus response.blob concurrency to MAX_IMAGE_CONCURRENCY", async () => {
  const { doc } = createFakeDom("https://x.com/home");
  const pngBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
  const docCreate = doc.createElement.bind(doc);
  doc.createElement = (tag) => {
    const el = docCreate(tag);
    if (tag === "canvas") {
      el.getContext = () => ({ fillRect() {}, drawImage() {} });
      el.toBlob = (cb, mime) => cb(new Blob([pngBytes], { type: mime || "image/png" }));
    }
    if (tag === "main") el.getBoundingClientRect = () => ({ width: 500, height: 200 });
    return el;
  };
  function ser(node) {
    if (node.nodeType === 3) return node.nodeValue;
    const attrs = Array.from(node.attributesMap, ([k, v]) => ` ${k}="${v}"`).join("");
    return `<${node.tagName}${attrs}>${node.childNodes.map(ser).join("")}</${node.tagName}>`;
  }
  class FakeFileReader {
    readAsDataURL(blob) {
      blob.arrayBuffer().then((buf) => {
        this.result = `data:${blob.type};base64,${Buffer.from(buf).toString("base64")}`;
        this.onload?.();
        this.onloadend?.();
      });
    }
  }

  let inFlight = 0;
  let maxInFlight = 0;
  const fakeFetch = async () => {
    inFlight += 1;
    maxInFlight = Math.max(maxInFlight, inFlight);
    return {
      ok: true,
      status: 200,
      type: "basic",
      blob: async () => {
        await new Promise((resolve) => setTimeout(resolve, 20));
        inFlight -= 1;
        return new Blob([pngBytes]);
      }
    };
  };

  const ctx = vm.createContext({
    document: doc,
    Image: class {
      set src(_v) {
        this.naturalWidth = 10;
        this.naturalHeight = 10;
        queueMicrotask(() => this.onload?.());
      }
    },
    createImageBitmap: async () => ({ width: 10, height: 10, close() {} }),
    XMLSerializer: class { serializeToString(n) { return ser(n); } },
    FileReader: FakeFileReader,
    fetch: fakeFetch,
    AbortController, DOMException, URL, Blob, Uint8Array, setTimeout, clearTimeout
  });
  vm.runInContext(readSource("post-render.js"), ctx);

  const imgNodes = Array.from({ length: 8 }, (_, i) => ({
    t: "img",
    m: 1,
    a: { src: `https://pbs.twimg.com/media/c${i}.png` }
  }));
  const res = await ctx.xShotRenderPostSnapshot({
    theme: "light",
    dpr: 1,
    posts: [{
      id: "1",
      render: { width: 500, background: "rgb(255,255,255)", styles: ["width:500px"], pseudos: [], defs: [], fonts: [],
        root: { t: "article", s: 0, c: imgNodes } }
    }]
  }, new AbortController().signal);

  assert.equal(res.ok, true);
  assert.ok(maxInFlight <= 6, `Expected max in-flight <= 6, got ${maxInFlight}`);
});

test("xShotReadMountedCarousel accepts eager unloaded MEDIA_PATH photo and padEnd excluded from scrollWidth", () => {
  const { doc, getComputedStyle } = createFakeDom("https://x.com/U_KAyano/status/2137734005063815542");
  const scroller = doc.createElement("div");
  scroller.clientWidth = 598;
  scroller.offsetWidth = 598;
  scroller.clientLeft = 0;
  scroller.scrollLeft = 0;
  scroller._rect = { left: 0, top: 0, right: 598, bottom: 389, width: 598, height: 389 };
  scroller._computed = {
    display: "flex",
    "overflow-x": "auto",
    "column-gap": "4px",
    "padding-left": "16px",
    "padding-right": "16px",
    width: "598px",
    height: "389px"
  };

  const makeSlide = (index, left, width, eagerUnloaded) => {
    const slide = doc.createElement("div");
    slide._rect = { left, top: 0, right: left + width, bottom: 384, width, height: 384 };
    const img = doc.createElement("img");
    img.setAttribute("src", `https://pbs.twimg.com/media/e${index}?format=jpg&name=large`);
    img.complete = !eagerUnloaded;
    img.naturalWidth = eagerUnloaded ? 0 : width;
    img.naturalHeight = eagerUnloaded ? 0 : 384;
    img._rect = slide._rect;
    const link = doc.createElement("a");
    link.setAttribute("href", `/U_KAyano/status/2137734005063815542/photo/${index}`);
    link._rect = slide._rect;
    slide.append(img, link);
    return slide;
  };
  const s1 = makeSlide(1, 16, 432, true);
  const s2 = makeSlide(2, 452, 452, false);
  // Simulate flex container scrollWidth excluding trailing padEnd (904 instead of 920).
  scroller.scrollWidth = 904;
  scroller.append(s1, s2);
  doc.body.append(scroller);

  const ctx = vm.createContext({
    document: doc,
    location: { href: "https://x.com/U_KAyano/status/2137734005063815542" },
    Node: { ELEMENT_NODE: 1, TEXT_NODE: 3, DOCUMENT_POSITION_FOLLOWING: 4 },
    URL,
    getComputedStyle,
    performance
  });
  vm.runInContext(readSource("dom-shared.js"), ctx);
  vm.runInContext(readSource("post-snapshot.js"), ctx);

  const items = ctx.xShotReadMountedCarousel(scroller, "2137734005063815542");
  assert.equal(items.length, 2);
  assert.deepEqual([items[0].width, items[0].height], [432, 384]);
  assert.equal(items[0].src, "https://pbs.twimg.com/media/e1?format=jpg&name=large");
});

test("post-render retries empty body and truncated decode with cache no-store and downgraded size, and diagnoses SVG decode failure", async () => {
  const { doc } = createFakeDom("https://x.com/home");
  const pngBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
  const docCreate = doc.createElement.bind(doc);
  doc.createElement = (tag) => {
    const el = docCreate(tag);
    if (tag === "canvas") {
      el.getContext = () => ({ fillRect() {}, drawImage() {} });
      el.toBlob = (cb, mime) => cb(new Blob([pngBytes], { type: mime || "image/png" }));
    }
    if (tag === "main") el.getBoundingClientRect = () => ({ width: 500, height: 200 });
    return el;
  };
  function ser(node) {
    if (node.nodeType === 3) return node.nodeValue;
    const attrs = Array.from(node.attributesMap, ([k, v]) => ` ${k}="${v}"`).join("");
    return `<${node.tagName}${attrs}>${node.childNodes.map(ser).join("")}</${node.tagName}>`;
  }
  class FakeFileReader {
    readAsDataURL(blob) {
      blob.arrayBuffer().then((buf) => {
        this.result = `data:${blob.type};base64,${Buffer.from(buf).toString("base64")}`;
        this.onload?.();
        this.onloadend?.();
      });
    }
  }

  const calls = [];
  let decodeCount = 0;
  let failSvg = false;
  const fakeFetch = async (url, init) => {
    calls.push({ url, cache: init.cache });
    if (calls.length === 1) {
      return { ok: true, status: 200, type: "basic", blob: async () => new Blob([]) };
    }
    return { ok: true, status: 200, type: "basic", blob: async () => new Blob([pngBytes]) };
  };
  const ctx = vm.createContext({
    document: doc,
    Image: class {
      set src(v) {
        if (v.startsWith("data:image/svg+xml")) {
          if (failSvg) {
            queueMicrotask(() => this.onerror?.());
            return;
          }
          this.naturalWidth = 500;
          this.naturalHeight = 200;
          queueMicrotask(() => this.onload?.());
          return;
        }
        decodeCount += 1;
        if (decodeCount === 1) {
          queueMicrotask(() => this.onerror?.());
          return;
        }
        this.naturalWidth = 100;
        this.naturalHeight = 80;
        queueMicrotask(() => this.onload?.());
      }
    },
    createImageBitmap: async () => {
      if (decodeCount === 0) throw new Error("truncated image");
      return { width: 100, height: 80, close() {} };
    },
    XMLSerializer: class { serializeToString(n) { return ser(n); } },
    FileReader: FakeFileReader,
    fetch: fakeFetch,
    AbortController, DOMException, URL, Blob, Uint8Array, setTimeout, clearTimeout
  });
  vm.runInContext(readSource("post-render.js"), ctx);

  const snapshot = {
    theme: "light",
    dpr: 1,
    posts: [{
      id: "1",
      render: {
        width: 500,
        background: "rgb(255,255,255)",
        styles: ["width:500px"],
        pseudos: [],
        defs: [],
        fonts: [],
        root: { t: "article", s: 0, c: [{ t: "img", m: 1, a: { src: "https://pbs.twimg.com/media/trunc?format=jpg&name=large" } }] }
      }
    }]
  };

  const okRes = await ctx.xShotRenderPostSnapshot(snapshot, new AbortController().signal);
  assert.equal(okRes.ok, true);
  assert.equal(calls.length, 3);
  assert.equal(calls[0].cache, "force-cache");
  assert.equal(calls[1].cache, "no-store");
  assert.equal(calls[2].cache, "no-store");
  assert.ok(calls[2].url.includes("name=medium"));

  // Double SVG sheet decode failure reports diagnostic message.
  failSvg = true;
  await assert.rejects(
    () => ctx.xShotRenderPostSnapshot(snapshot, new AbortController().signal),
    /SVG 解码失败/
  );
});

test("offscreen stale heartbeat callback never closes or revokes a completed or newer job", async () => {
  let onMessage = null;
  let heartbeatFn = null;
  let closed = 0;
  const revoked = [];
  const aliveResolvers = [];
  const ctx = vm.createContext({
    XShotPngStitcher: class { begin() {} addFrame() {} finish() {} abort() {} },
    xShotRenderPostSnapshot: async () => ({ ok: true, blob: new Blob([new Uint8Array([1, 2])], { type: "image/png" }), width: 10, height: 10 }),
    window: { addEventListener() {}, close() { closed += 1; } },
    chrome: {
      runtime: {
        onMessage: { addListener(fn) { onMessage = fn; } },
        sendMessage: (msg) => {
          if (msg.type === "X_SHOT_ALIVE") {
            return new Promise((resolve) => aliveResolvers.push(resolve));
          }
          return Promise.resolve({ ok: true });
        }
      }
    },
    URL: { createObjectURL: () => "blob://job-1", revokeObjectURL: (u) => revoked.push(u) },
    AbortController,
    Blob,
    setInterval: (fn) => { heartbeatFn = fn; return 1; },
    clearInterval: () => {},
    setTimeout,
    clearTimeout
  });
  vm.runInContext(readSource("offscreen.js"), ctx);

  let response;
  await new Promise((resolve) => {
    onMessage({ target: "offscreen", type: "X_SHOT_RENDER_POSTS", jobId: "j1", snapshot: {} }, {}, (res) => {
      response = res;
      resolve();
    });
    // Trigger heartbeat while j1 is still active, then let j1 finish before X_SHOT_ALIVE replies.
    heartbeatFn();
    heartbeatFn(); // A stalled response must not initiate another concurrent probe.
  });
  assert.equal(response.ok, true);
  assert.equal(aliveResolvers.length, 1);

  aliveResolvers.shift()({ alive: false });
  await new Promise(setImmediate);
  assert.equal(closed, 0);
  assert.deepEqual(revoked, []);
});

test("authorTimeLayout preserves timestamps and keeps nested siblings shrinkable in classic X and XDS headers", () => {
  const mkSnapshot = (useXds, directLink) => {
    const { doc, getComputedStyle } = createFakeDom("https://x.com/author/status/42");
    doc.body._computed = { "background-color": "rgb(255, 255, 255)" };
    const article = doc.createElement("article");
    article.setAttribute("data-testid", "tweet");
    article._rect = { width: 240, height: 120, left: 0, top: 0, right: 240, bottom: 120 };
    article._computed = { display: "flex", "flex-direction": "column", width: "240px", height: "120px" };

    const header = doc.createElement("header");
    if (useXds) header.setAttribute("class", "x-middot-group");
    else header.setAttribute("data-testid", "User-Name");
    header._rect = { width: 240, height: 24 };
    header._computed = { display: "flex", "flex-direction": "row", width: "240px", height: "24px", "min-width": "0px" };

    const nameBox = doc.createElement("div");
    const nameInner = doc.createElement("div");
    const nameLink = doc.createElement("a");
    const nameSpan = doc.createElement("span");
    nameSpan.textContent = "Very Long Display Name";
    for (const el of [nameBox, nameInner, nameLink, nameSpan]) {
      el._computed = { display: "flex", "min-width": "0px", "overflow-x": "clip", "white-space-collapse": "preserve", "text-wrap-mode": "nowrap" };
    }
    nameLink.append(nameSpan);
    nameInner.append(nameLink);
    nameBox.append(nameInner);

    const meta = doc.createElement("div");
    const metaInner = doc.createElement("div");
    const handle = doc.createElement("a");
    const handleSpan = doc.createElement("span");
    handleSpan.textContent = "@very_long_handle";
    const dot = doc.createElement("span");
    dot.textContent = "·";
    const dateWrap = doc.createElement("div");
    const dateLink = doc.createElement("a");
    dateLink.setAttribute("href", "/author/status/42");
    const time = doc.createElement("time");
    time.textContent = "12小时";
    for (const el of [meta, metaInner, handle, handleSpan, dot, dateWrap, dateLink, time]) {
      el._computed = { display: "flex", "min-width": "0px", "max-width": el === meta ? "143px" : el === dateWrap ? "39px" : "none", "font-weight": el === time ? "400" : "700" };
    }
    handle.append(handleSpan);
    if (directLink) {
      dateLink.setAttribute("id", "_r_1o_-time");
      dateLink.textContent = time.textContent;
    } else {
      dateLink.append(time);
    }
    dateWrap.append(dateLink);
    metaInner.append(handle, dot, dateWrap);
    meta.append(metaInner);

    const body = doc.createElement("div");
    body.setAttribute("data-testid", "tweetText");
    body.textContent = "Body";
    header.append(nameBox, meta);
    article.append(header, body);
    doc.body.append(article);

    const ctx = vm.createContext({
      document: doc,
      location: { href: "https://x.com/author/status/42" },
      Node: { ELEMENT_NODE: 1, TEXT_NODE: 3, DOCUMENT_POSITION_FOLLOWING: 4 },
      URL,
      getComputedStyle,
      performance
    });
    vm.runInContext(readSource("post-snapshot.js"), ctx);
    return ctx.xShotReadPost(article);
  };

  for (const [useXds, directLink] of [[false, false], [true, false], [true, true]]) {
    const post = mkSnapshot(useXds, directLink);
    const styles = post.render.styles;
    const findNode = (node, pred) => {
      if (!node || typeof node !== "object") return null;
      if (pred(node)) return node;
      for (const child of node.c || []) {
        const hit = findNode(child, pred);
        if (hit) return hit;
      }
      return null;
    };
    const styleOf = (pred) => {
      const node = findNode(post.render.root, pred);
      assert.ok(node, `node not found for useXds=${useXds}`);
      return styles[node.s] || "";
    };
    const timeStyle = styleOf((n) => directLink ? n.t === "a" && n.c?.[0] === "12小时" : n.t === "time");
    assert.ok(timeStyle.includes("min-width:max-content"));
    assert.ok(timeStyle.includes("max-width:none"));
    assert.ok(timeStyle.includes("flex-shrink:0"));

    const metaStyle = styleOf((n) => n.t === "div" && (styles[n.s] || "").includes("max-width:143px"));
    assert.ok(metaStyle.includes("max-width:100%"));
    assert.ok(metaStyle.includes("flex-shrink:0"));

    // Nested display-name link wrapper and handle span both keep min-width:0
    const nameSpanStyle = styleOf((n) => n.t === "span" && n.c?.[0] === "Very Long Display Name");
    assert.ok(nameSpanStyle.includes("min-width:0"));
    const handleSpanStyle = styleOf((n) => n.t === "span" && n.c?.[0] === "@very_long_handle");
    assert.ok(handleSpanStyle.includes("min-width:0"));
  }
});

test("xShotRenderPostSnapshot reports timings, starts DOM images before fonts, and tracks cached fonts", async () => {
  const { doc } = createFakeDom("https://x.com/home");
  const woff2Bytes = Buffer.concat([Buffer.from("wOF2"), Buffer.from([0, 1, 2, 3])]);
  const pngBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
  const origCreate = doc.createElement.bind(doc);
  doc.createElement = (tag) => {
    const el = origCreate(tag);
    if (tag === "canvas") {
      el.width = 0;
      el.height = 0;
      el.getContext = () => ({ fillStyle: "", fillRect() {}, drawImage() {} });
      el.toBlob = (cb) => cb(new Blob([pngBytes], { type: "image/png" }));
    }
    if (tag === "main") el.getBoundingClientRect = () => ({ width: 500, height: 200 });
    return el;
  };
  function ser(node) {
    if (node.nodeType === 3) return node.nodeValue;
    const attrs = Array.from(node.attributesMap, ([k, v]) => ` ${k}="${v}"`).join("");
    return `<${node.tagName}${attrs}>${node.childNodes.map(ser).join("")}</${node.tagName}>`;
  }
  class FakeFileReader {
    readAsDataURL(blob) {
      blob.arrayBuffer().then((buf) => {
        this.result = `data:${blob.type};base64,${Buffer.from(buf).toString("base64")}`;
        this.onload?.();
        this.onloadend?.();
      });
    }
  }
  const fetchCalls = [];
  const ctx = vm.createContext({
    document: doc,
    Image: class {
      set src(v) {
        this.naturalWidth = 100;
        this.naturalHeight = 80;
        queueMicrotask(() => this.onload?.());
      }
    },
    createImageBitmap: async () => ({ width: 100, height: 80, close() {} }),
    XMLSerializer: class { serializeToString(n) { return ser(n); } },
    FileReader: FakeFileReader,
    fetch: async (url, init = {}) => {
      fetchCalls.push({ url, cache: init.cache });
      if (url.endsWith(".woff2")) return { ok: true, blob: async () => new Blob([woff2Bytes]) };
      return { ok: true, blob: async () => new Blob([pngBytes]) };
    },
    AbortController, DOMException, URL, Blob, Uint8Array, setTimeout, clearTimeout
  });
  vm.runInContext(readSource("post-render.js"), ctx);

  const snapshot = {
    theme: "light",
    dpr: 1,
    posts: [{
      id: "1",
      render: {
        width: 500,
        background: "rgb(255,255,255)",
        styles: ["width:500px"],
        pseudos: [],
        defs: [],
        fonts: [{ family: "TwitterChirp", src: "https://abs-0.twimg.com/fonts/order.woff2", weight: "400", style: "normal" }],
        root: { t: "article", s: 0, c: [{ t: "img", m: 1, a: { src: "https://pbs.twimg.com/media/order.png" } }] }
      }
    }]
  };

  const first = await ctx.xShotRenderPostSnapshot(snapshot, new AbortController().signal);
  assert.equal(fetchCalls[0].url, "https://pbs.twimg.com/media/order.png");
  assert.equal(fetchCalls[1].url, "https://abs-0.twimg.com/fonts/order.woff2");
  assert.equal(fetchCalls[1].cache, "force-cache");
  assert.equal(first.timings.imageCount, 1);
  assert.ok(first.timings.slowestImageMs >= 0 && first.timings.slowestImageMs <= first.timings.totalMs);
  assert.equal(first.timings.fontCount, 1);
  assert.equal(first.timings.fontCached, 0);
  for (const key of ["assetsMs", "fontsMs", "measureMs", "svgMs", "encodeMs", "totalMs"]) {
    assert.equal(typeof first.timings[key], "number");
    assert.ok(first.timings[key] >= 0);
  }

  const callsBeforeSecond = fetchCalls.length;
  const second = await ctx.xShotRenderPostSnapshot(snapshot, new AbortController().signal);
  assert.equal(second.timings.fontCount, 1);
  assert.equal(second.timings.fontCached, 1);
  assert.ok(!fetchCalls.slice(callsBeforeSecond).some((c) => c.url.endsWith(".woff2")));
});
