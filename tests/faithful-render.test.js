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
  assert.equal(result.ok, true);
  assert.deepEqual([result.width, result.height], [598, 320]);
  assert.ok(!requests.some((u) => u.includes("evil.test")));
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
        create: async () => ({ id: 77 }),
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
