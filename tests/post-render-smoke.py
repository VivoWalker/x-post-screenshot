"""Run the share-card tests with Python Playwright and CHROMIUM set to Chrome."""
import base64
import os
from pathlib import Path
import shutil
import struct
import unittest
import zlib

from playwright.sync_api import sync_playwright


ROOT = Path(os.getenv("XSHOT_EXTENSION_ROOT") or Path(__file__).resolve().parents[1]).resolve()
ORIGIN = "https://share-card.test"
PHOTO = "https://pbs.twimg.com/media/share-card-test.png"
CARD_PHOTO = "https://pbs.twimg.com/card_img/share-card-preview.png"


def png(width, stripes):
    def chunk(kind, data):
        return struct.pack(">I", len(data)) + kind + data + struct.pack(">I", zlib.crc32(kind + data))

    rows = b"".join((b"\0" + bytes(color) * width) * count for count, color in stripes)
    height = sum(count for count, _ in stripes)
    header = struct.pack(">IIBBBBB", width, height, 8, 2, 0, 0, 0)
    return b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", header) + chunk(b"IDAT", zlib.compress(rows)) + chunk(b"IEND", b"")


def image_data(width, stripes):
    return "data:image/png;base64," + base64.b64encode(png(width, stripes)).decode("ascii")


def post(**fields):
    return {
        "id": "1", "name": "Author 作者", "handle": "@author", "avatar": "", "text": "Post 正文",
        "translation": "", "time": "10:24 AM · Dec 5, 2026", "metrics": [{"label": "like", "value": "42"}],
        "images": [], "quote": None,
    } | fields


class PostRenderSmoke(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.playwright = sync_playwright().start()
        cls.addClassCleanup(cls.playwright.stop)
        if os.getenv("XSHOT_BROWSER") == "firefox":
            cls.browser = cls.playwright.firefox.launch()
        else:
            cls.browser = cls.playwright.chromium.launch(executable_path=os.getenv("CHROMIUM") or shutil.which("chromium"))
        cls.addClassCleanup(cls.browser.close)
        print(cls.browser.browser_type.name, cls.browser.version, flush=True)

    def setUp(self):
        self.context = self.browser.new_context()
        self.addCleanup(self.context.close)
        self.page = self.context.new_page()
        self.requests = []
        self.context.route("**/*", self.route)
        self.page.goto(ORIGIN + "/")
        script = ROOT / "post-render.js"
        if script.is_file():
            self.page.add_script_tag(path=script)

    def route(self, route):
        url = route.request.url
        if url == ORIGIN + "/":
            route.fulfill(content_type="text/html", body="<!doctype html><meta charset=utf-8>")
            return
        self.requests.append(url)
        if url == PHOTO:
            route.fulfill(content_type="image/png", headers={"Access-Control-Allow-Origin": ORIGIN},
                          body=png(220, [(32, (17, 211, 52)), (52, (24, 79, 236))]))
        elif url == PHOTO + "?redirect":
            route.fulfill(status=302, headers={"location": "https://outside.test/private",
                                              "Access-Control-Allow-Origin": ORIGIN})
        elif url == PHOTO + "?pending":
            # Aborting the renderer's fetch doesn't finish Playwright's route.
            self.addCleanup(route.abort)
        else:
            route.fulfill(status=404, headers={"Access-Control-Allow-Origin": ORIGIN})

    def check_renderer_exists(self):
        self.assertEqual(self.page.evaluate("typeof xShotRenderPostSnapshot"), "function",
                         "The offscreen PNG renderer is missing")

    def render(self, posts, theme="light", scan_colors=(), scan_x=0.5, *, dpr=2, card_padding=False):
        self.check_renderer_exists()
        return self.page.evaluate("""async ({snapshot, scanColors, scanX}) => {
          const result = await xShotRenderPostSnapshot(snapshot, new AbortController().signal);
          const image = new Image();
          const url = URL.createObjectURL(result.blob);
          image.src = url;
          await image.decode();
          URL.revokeObjectURL(url);
          const canvas = document.createElement("canvas");
          canvas.width = image.naturalWidth;
          canvas.height = image.naturalHeight;
          const context = canvas.getContext("2d");
          context.drawImage(image, 0, 0);
          const data = context.getImageData(Math.floor(canvas.width * scanX), 0, 1, canvas.height).data;
          const spans = scanColors.map(color => {
            const matches = (pixels, offset) => color.every((component, i) => pixels[offset + i] === component);
            const rows = [];
            for (let y = 0; y < canvas.height; y++) {
              if (matches(data, 4 * y)) rows.push(y);
            }
            if (!rows.length) return {size: 0, rowWidth: 0};
            const row = context.getImageData(0, rows[Math.floor(rows.length / 2)], canvas.width, 1).data;
            let rowWidth = 0;
            for (let x = 0; x < canvas.width; x++) {
              if (matches(row, 4 * x)) rowWidth++;
            }
            return {first: rows[0], last: rows.at(-1), size: rows.length, rowWidth};
          });
          return {
            ok: result.ok, width: result.width, height: result.height, scaled: result.scaled,
            imageWidth: canvas.width, imageHeight: canvas.height, png: result.blob.type === "image/png",
            paper: Array.from(context.getImageData(0, 0, 1, 1).data), spans
          };
        }""", {
            "snapshot": {"theme": theme, "posts": posts, "dpr": dpr, "cardPadding": card_padding},
            "scanColors": scan_colors, "scanX": scan_x,
        })

    def test_compact_timestamp_survives_narrow_author_link(self):
        self.page.set_content("""<style>
          article {width:300px;font:16px/24px sans-serif}
          header {display:flex;overflow:hidden}
          .name {flex:1;min-width:0;overflow:hidden;white-space:nowrap}
          .date {display:flex;overflow:hidden;max-width:27px;white-space:nowrap}
          time {display:block;overflow:hidden}
          time span {display:inline-block;padding-right:16px;background:rgb(17,211,52);color:rgb(17,211,52)}
        </style><article data-testid="tweet"><header data-testid="User-Name">
          <a class="name" href="/launch">Launch team with a long name and handle @launch</a>
          <a class="date" href="/launch/status/42"><time>4小<span>时</span></time></a>
        </header><div data-testid="tweetText">Body</div></article>""")
        self.page.add_script_tag(path=ROOT / "post-snapshot.js")
        snapshot = self.page.locator("article").evaluate("el => xShotReadPost(el)")
        for scale in (1, 2):
            result = self.render([snapshot], scan_colors=[(17, 211, 52)], scan_x=0.98, dpr=scale)
            self.assertGreaterEqual(result["spans"][0]["rowWidth"], 15 * scale)

    def test_compact_timestamp_in_nested_x_author_row(self):
        # X clips both the handle/time group and its nested flex wrappers.
        # The renderer may use a wider fallback font than the live timeline.
        cases = [
            (320, """<style>
              article {width:320px;font:16px/24px sans-serif}
              header,header div,header a {display:flex;min-width:0;overflow:clip visible;white-space:nowrap}
              .name {flex:1 1 auto}
              .meta {max-width:143px}
              .date {flex:none;max-width:39px}
              time span {display:inline-block;padding-right:16px;background:rgb(17,211,52);color:rgb(17,211,52)}
            </style><article data-testid="tweet"><header data-testid="User-Name">
              <a class="name" href="/launch">A long author name that must yield space for the timestamp</a>
              <div class="meta"><div><a href="/launch">@launch_team</a><span>·</span>
                <div class="date"><a href="/launch/status/42"><time>12小<span>时</span></time></a></div>
              </div></div>
            </header><div data-testid="tweetText">Body</div></article>"""),
            (240, """<style>
              article {width:240px;font:16px/24px sans-serif}
              header,header div,header a {display:flex;min-width:0;overflow:clip visible;white-space:nowrap}
              .name {flex:1 1 auto}
              .meta {max-width:143px}
              .date {flex:none;max-width:39px}
              time span {display:inline-block;padding-right:16px;background:rgb(17,211,52);color:rgb(17,211,52)}
            </style><article data-testid="tweet"><header data-testid="User-Name">
              <div class="name"><div><a href="/launch"><span>A very long author display name that must yield space</span></a></div></div>
              <div class="meta"><div><a href="/launch"><span>@very_long_launch_team_handle</span></a><span>·</span>
                <div class="date"><a href="/launch/status/42"><time>12小<span>时</span></time></a></div>
              </div></div>
            </header><div data-testid="tweetText">Body</div></article>""")
        ]
        for width, html in cases:
            with self.subTest(width=width):
                self.page.set_content(html)
                self.page.add_script_tag(path=ROOT / "post-snapshot.js")
                snapshot = self.page.locator("article").evaluate("el => xShotReadPost(el)")
                for scale in (1, 2):
                    result = self.render([snapshot], scan_colors=[(17, 211, 52)], scan_x=0.98, dpr=scale)
                    self.assertEqual(result["width"], width * scale)
                    self.assertGreaterEqual(result["spans"][0]["rowWidth"], 15 * scale)

    def test_compact_timestamp_in_xds_direct_permalink(self):
        # Live XDS puts the time text directly in a link, after the shrinking
        # display name. The middot comes from the wrapper's pseudo-element.
        self.page.set_content("""<style>
          article {width:320px;font:16px/24px sans-serif}
          header,.x-middot-group,.name,.name a,.date,.date a {display:flex;white-space:nowrap}
          .x-middot-group,.name,.name a {min-width:0;max-width:100%}
          .name a span {overflow:clip;text-overflow:ellipsis;min-width:0}
          .date {flex-shrink:0;width:fit-content}
          .date::before {content:"·";margin:0 4px}
          .date a {max-width:100%;width:fit-content;color:rgb(17,211,52);
                   background:rgb(17,211,52);padding-right:16px}
          aside {flex:none;width:32px;background:rgb(51,71,191)}
        </style><article data-testid="tweet"><header>
          <div class="x-middot-group"><div class="name">
            <a href="/launch"><span>Very long display name and username @launch_team</span></a></div>
            <span class="date"><a id="_r_1o_-time" href="https://x.com/launch/status/42">11分钟</a></span>
          </div><aside></aside>
        </header><div data-testid="tweetText">Body</div></article>""")
        self.page.add_script_tag(path=ROOT / "post-snapshot.js")
        snapshot = self.page.locator("article").evaluate("el => xShotReadPost(el)")
        self.assertEqual(snapshot["time"], "11分钟")
        for scale in (1, 2):
            for column, color in ((0.88, (17, 211, 52)), (0.98, (51, 71, 191))):
                result = self.render([snapshot], scan_colors=[color], scan_x=column, dpr=scale)
                self.assertEqual(result["width"], 320 * scale)
                self.assertGreaterEqual(result["spans"][0]["rowWidth"], 15 * scale)

    def test_cold_photo_starts_before_decorations(self):
        calls = self.page.evaluate("""async ({photo, data}) => {
          const original = window.fetch;
          const calls = [];
          window.fetch = (url, init) => {
            calls.push([url, init.cache || "default"]);
            return original(data);
          };
          try {
            const styles = Array.from({length:4}, (_, i) =>
              'background-image:url("' + photo + '?icon=' + i + '")');
            const root = {t:"article", c:[{t:"img", m:1, a:{src:photo}}]};
            await xShotRenderPostSnapshot({posts:[{render:{width:100, styles, root}}]});
            return calls;
          } finally { window.fetch = original; }
        }""", {"photo": PHOTO, "data": image_data(100, [(20, (185, 50, 81))])})
        self.assertEqual(len(calls), 5)
        self.assertEqual(calls[0], [PHOTO, "force-cache"])

    def test_parallel_card_assets_are_deduplicated_and_keep_order(self):
        colors = [(185, 50, 81), (55, 61, 185), (120, 155, 26), (14, 183, 148), (220, 110, 72)]
        # Hold the first requests until their peers start. Resolve in reverse order.
        result = self.page.evaluate("""async ({photos, base}) => {
          const requests = [];
          const waiters = [];
          const original = window.fetch;
          let peak = 0;
          let active = 0;
          let longestHold = 0;
          window.fetch = async (url, options) => {
            const started = performance.now();
            requests.push(url);
            peak = Math.max(peak, ++active);
            await new Promise(resolve => waiters.push(resolve));
            longestHold = Math.max(longestHold, performance.now() - started);
            active--;
            return original(photos[Number(url.split("?")[1])] || photos[0], options);
          };
          const posts = photos.map((_, i) => ({render: {
            width: 100, styles: ['display:block;background-image:url("' + base + '?shared")', 'display:block'],
            root: {t:"article", s:0, c:[{t:"img", s:1, m:1, a:{src:base + "?" + i}}]}
          }}));
          try {
            const work = xShotRenderPostSnapshot({posts, dpr:1});
            const release = () => waiters.splice(0).reverse().forEach(resolve => resolve());
            const timer = setInterval(release, 15);
            let output;
            try { output = await work; } finally { clearInterval(timer); }
            const bitmap = await createImageBitmap(output.blob);
            const ctx = new OffscreenCanvas(bitmap.width, bitmap.height).getContext("2d");
            ctx.drawImage(bitmap, 0, 0);
            bitmap.close();
            return {peak, requests, longestHold, timings: output.timings, rows: posts.map((_,i) =>
              [...ctx.getImageData(10, i*20+10, 1, 1).data].slice(0,3))};
          } finally {
            window.fetch = original;
          }
        }""", {"photos": [image_data(100, [(20, c)]) for c in colors], "base": PHOTO})
        self.assertEqual(result["rows"], [list(c) for c in colors])
        self.assertEqual(len(result["requests"]), len(colors) + 1)
        timings = result["timings"]
        self.assertEqual(timings["imageCount"], len(result["requests"]))
        # The longest asset must include the simulated network wait. Allow rounding to 0.1 ms.
        self.assertGreaterEqual(timings["slowestImageMs"] + 0.1, result["longestHold"])
        self.assertLessEqual(timings["slowestImageMs"], timings["assetsMs"])
        self.assertGreaterEqual(result["peak"], 3)
        self.assertLess(result["peak"], len(colors) + 1)

    def test_page_image_reuse_and_recovery(self):
        self.page.add_script_tag(path=ROOT / "post-snapshot.js")
        for cors in ("anonymous", None):
            with self.subTest(cors=cors):
                attr = 'crossorigin="anonymous"' if cors else ''
                self.page.set_content(f'<article><img {attr} src="{PHOTO}"><img {attr} src="{PHOTO}"></article>')
                self.page.evaluate("Promise.all([...document.images].map(img => img.decode()))")
                self.requests.clear()
                stats = self.page.evaluate("""async src => {
                  const article = document.querySelector("article");
                  const {images, direct} = await xShotPreparePageImages(article).ready;
                  const img = {t:"img",m:1,a:{src}};
                  const posts = [{render:{width:250,styles:[],root:{t:"article",c:[img,img]}}}];
                  const {timings} = await xShotRenderPostSnapshot({posts,pageImages:images});
                  return [direct,timings.reusedImages,timings.imageCount];
                }""", PHOTO)
                self.assertEqual(stats, [int(bool(cors)), 1, 1])
                self.assertEqual(self.requests, [] if cors else [PHOTO])
        self.requests.clear()
        reused = self.page.evaluate("""async src => {
          const posts = [{render:{width:250,styles:[],root:{t:"article",c:[{t:"img",m:1,a:{src}}]}}}];
          const {timings} = await xShotRenderPostSnapshot({posts,pageImages:{[src]:"data:image/png;base64,YmFk"}});
          return timings.reusedImages;
        }""", PHOTO)
        self.assertEqual(reused, 0)
        self.assertEqual(self.requests, [PHOTO])

    def test_page_image_warmup_excludes_drafts_popups_and_invisible_images(self):
        self.page.add_script_tag(path=ROOT / "dom-shared.js")
        self.page.add_script_tag(path=ROOT / "post-snapshot.js")
        self.page.set_content(f"""<article>
            <form><div role="textbox" contenteditable="plaintext-only">Draft</div><img src="{PHOTO}"></form>
            <div role="dialog"><img src="{PHOTO}"></div>
            <div data-testid="HoverCard"><img src="{PHOTO}"></div>
            <div style="opacity:0"><img src="{PHOTO}"></div>
            <img style="visibility:hidden" src="{PHOTO}">
            <img style="width:0" src="{PHOTO}">
        </article>""")
        self.page.evaluate("Promise.all([...document.images].map(img => img.decode()))")
        self.requests.clear()
        result = self.page.evaluate("""async () => {
          const read = xShotPreparePageImages(document.querySelector("article"));
          return read ? await read.ready : null;
        }""")
        self.assertIsNone(result)
        self.assertEqual(self.requests, [])

    def test_page_image_stops_oversized_stream_without_content_length(self):
        self.page.set_content(f'<article><img src="{PHOTO}"></article>')
        self.page.add_script_tag(path=ROOT / "post-snapshot.js")
        self.assertEqual(self.page.evaluate("""async () => {
          await document.images[0].decode();
          const original = window.fetch;
          let cancelled = false;
          window.fetch = async () => new Response(new ReadableStream({
            start(controller) {
              controller.enqueue(new Uint8Array(1024 * 1024));
              controller.enqueue(new Uint8Array(1));
            },
            pull(controller) { controller.close(); },
            cancel() { cancelled = true; }
          }, {highWaterMark: 0}), {headers: {"Content-Type": "image/png"}});
          try {
            const result = await xShotPreparePageImages(document.querySelector("article")).ready;
            return [result, cancelled];
          } finally { window.fetch = original; }
        }"""), [{"images": {}, "direct": 0}, True])

    def test_page_image_preserves_srcset_resolution(self):
        self.page.set_content(f'<article><img crossorigin="anonymous" srcset="{PHOTO} 2x"></article>')
        self.page.add_script_tag(path=ROOT / "post-snapshot.js")
        size = self.page.evaluate("""async () => {
          const img = document.images[0];
          await img.decode();
          const {images} = await xShotPreparePageImages(document.querySelector("article")).ready;
          const copy = new Image();
          copy.src = images[img.currentSrc];
          await copy.decode();
          return [copy.naturalWidth, copy.naturalHeight];
        }""")
        self.assertEqual(size, [220, 84])

    def test_page_image_recovers_from_invalid_cached_header(self):
        calls = self.page.evaluate("""async src => {
          const original = window.fetch;
          const calls = [];
          window.fetch = (url, init) => {
            calls.push([url, init.cache]);
            if (init.cache === "force-cache") return Promise.resolve(new Response("bad header"));
            return original(url, init);
          };
          try {
            const root = {t:"article", c:[{t:"img", m:1, a:{src}}]};
            await xShotRenderPostSnapshot({posts:[{render:{width:100, styles:[], root}}]});
            return calls;
          } finally { window.fetch = original; }
        }""", PHOTO)
        self.assertEqual(calls, [[PHOTO, "force-cache"], [PHOTO, "no-store"]])

    def test_page_image_abort_drops_pending_read(self):
        self.page.set_content(f'<article><img src="{PHOTO}"></article>')
        self.page.add_script_tag(path=ROOT / "post-snapshot.js")
        self.assertEqual(self.page.evaluate("""async () => {
          await document.images[0].decode();
          const original = window.fetch;
          let aborted = false;
          window.fetch = (_, init) => new Promise((_, reject) => {
            init.signal.addEventListener("abort", () => {aborted = true; reject(init.signal.reason)});
          });
          try {
            const read = xShotPreparePageImages(document.querySelector("article"));
            read.controller.abort();
            return [await read.ready, aborted];
          } finally { window.fetch = original; }
        }"""), [{"images": {}, "direct": 0}, True])

    def test_download_formats_decode_and_keep_clipboard_png(self):
        for mime in ("image/webp", "image/jpeg"):
            with self.subTest(mime=mime):
                outputs = self.page.evaluate("""async ({post, mime}) => {
                  const format = {mimeType:mime, quality:0.92};
                  const {blob, downloadBlob, width, height} = await xShotRenderPostSnapshot(
                    {posts:[post]}, null, null, {extraFormat:format});
                  const outputs = [];
                  for (const output of [blob, downloadBlob]) {
                    const bitmap = await createImageBitmap(output);
                    outputs.push([output.type, bitmap.width === width, bitmap.height === height]);
                    bitmap.close();
                  }
                  return outputs;
                }""", {"post": post(), "mime": mime})
                self.assertEqual(outputs, [["image/png", True, True], [mime, True, True]])

    @unittest.skipUnless((ROOT / "firefox-background.js").is_file(), "Requires the Firefox controller")
    def test_firefox_background_fallback_keeps_png_copy_and_webp_download_separate(self):
        self.page.route(ORIGIN + "/png-encode-worker.js", lambda route: route.fulfill(
            path=ROOT / "png-encode-worker.js", content_type="text/javascript"))
        self.page.evaluate("""() => {
          window.notices = [];
          window.browser = {
            clipboard: {setImageData() { throw Error("Clipboard denied"); }},
            tabs: {sendMessage: async (_, message) => { notices.push(message); return {ok:true}; }}
          };
        }""")
        self.page.add_script_tag(path=ROOT / "capture-controller.js")
        self.page.evaluate("window.installCaptureController = run => { window.runCapture = run; }")
        self.page.add_script_tag(path=ROOT / "firefox-background.js")
        result = self.page.evaluate("""async post => {
          const parts = [];
          let download;
          const job = {
            id:"ff", tabId:1, independent:true, copyInPage:true,
            controller:new AbortController(), step:fn => fn(),
            page: async (type, fields) => {
              if (type === "X_SHOT_BACKGROUND_PNG_PART") {
                parts.push(Uint8Array.from(atob(fields.data), c => c.charCodeAt(0)));
                return {ok:true, deferredCopy:fields.last};
              }
              if (type === "X_SHOT_DOWNLOAD") download = fields;
              return {ok:true};
            }
          };
          await runCapture(job, {outputAction:"both", downloadFormat:"webp"}, {posts:[post]});
          const png = new Blob(parts);
          const webp = await fetch(download.dataUrl).then(response => response.blob());
          const sizes = [];
          for (const blob of [png, webp]) {
            const image = await createImageBitmap(blob);
            sizes.push([image.width, image.height]);
            image.close();
          }
          const header = Array.from(new Uint8Array(await png.slice(0, 8).arrayBuffer()));
          return {header, sizes, type:webp.type, filename:download.filename, notices};
        }""", post())
        self.assertEqual(bytes(result["header"]), bytes.fromhex("89504e470d0a1a0a"))
        self.assertEqual(result["type"], "image/webp")
        self.assertTrue(result["filename"].endswith(".webp"))
        self.assertEqual(result["sizes"][0], result["sizes"][1])
        self.assertEqual(len(result["notices"]), 1)
        self.assertEqual(result["notices"][0]["deferredJobId"], "ff")
        self.assertNotIn("已复制", result["notices"][0]["text"])

    def test_rejects_silent_png_fallback_for_non_png_download(self):
        for both in (False, True):
            with self.subTest(both=both):
                error = self.page.evaluate("""async ({post, both}) => {
                  const format = {mimeType:"image/webp",quality:0.92};
                  const fallback = canvas => new Promise(resolve => canvas.toBlob(resolve, "image/png"));
                  try {
                    await xShotRenderPostSnapshot(
                      {posts:[post]}, null, fallback, both ? {extraFormat:format} : format);
                    return "";
                  } catch (e) { return e.message; }
                }""", {"post": post(), "both": both})
                self.assertIn("格式", error)

    def test_inline_png_avoids_fetch_and_spoofed_data_is_rejected(self):
        color = (43, 112, 189)
        self.page.evaluate("""() => {
          const original = window.fetch;
          window.inlineRequests = 0;
          window.fetch = (...args) => { window.inlineRequests++; return original(...args); };
        }""")
        image = image_data(60, [(32, color)])
        rendered = self.render([post(images=[{"src": image}])], scan_colors=[color])
        self.assertGreater(rendered["spans"][0]["size"], 0)
        self.assertEqual(self.page.evaluate("inlineRequests"), 0)
        with self.assertRaisesRegex(Exception, "配图"):
            self.render([post(images=[{"src": "data:image/png;base64,PHN2ZyB3aWR0aD0nMTAnLz4="}])])

    def test_link_card_only_post_preserves_preview_and_title_clamp(self):
        cover_color, footer_color = (33, 133, 211), (29, 175, 126)
        self.page.route(CARD_PHOTO, lambda route: route.fulfill(
            content_type="image/png", body=png(220, [(84, cover_color)]),
            headers={"Access-Control-Allow-Origin": ORIGIN},
        ))
        self.page.set_content(f"""<style>
          body {{ margin: 0; background: #fff; color: #15191d }}
          [role="article"] {{ width: 280px }}
          article {{ box-sizing: border-box; width: 280px; padding: 12px; font: 16px/20px sans-serif }}
          [data-testid="card.wrapper"] {{ display: block; overflow: hidden; border: 1px solid #b6bcc2;
            border-radius: 12px; text-decoration: none; color: inherit }}
          .cover {{ height: 84px; background: url('{CARD_PHOTO}') center/cover }}
          .title {{ display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 2; overflow: hidden }}
          footer {{ height: 18px; background: rgb{footer_color} }}
        </style><main><div role="article" data-href="https://x.com/launch/status/42"><article>
          <header data-testid="User-Name"><a href="https://x.com/launch">Launch team</a></header>
          <a data-testid="card.wrapper" href="https://example.test/mission">
            <div class="cover"></div>
            <div class="title">Mission overview<br>Launch window<br>Hidden line<br>Another hidden line</div>
          </a>
          <footer role="group"><button data-testid="like">7</button></footer>
        </article></div></main>""")
        self.page.add_script_tag(path=ROOT / "post-snapshot.js")
        source = self.page.locator("article")
        layout = source.evaluate("""post => ({
          height:post.offsetHeight,
          title:post.querySelector(".title").offsetHeight,
          coverTop:post.querySelector(".cover").getBoundingClientRect().top - post.getBoundingClientRect().top,
          footerTop:post.querySelector("footer").getBoundingClientRect().top - post.getBoundingClientRect().top
        })""")
        self.assertEqual(layout["title"], 40)
        for loader in ("xShotReadPost", "xShotLoadPost"):
            with self.subTest(loader=loader):
                snapshot = source.evaluate("""(article, loader) => loader === "xShotReadPost" ? xShotReadPost(article)
                    : xShotLoadPost(article, new AbortController().signal)""", loader)
                self.assertEqual((snapshot["id"], snapshot["text"], snapshot["images"]), ("42", "", []))
                self.assertFalse(snapshot["needsLoad"])
                for dpr in (1, 2):
                    result = self.render([snapshot], scan_colors=[cover_color, footer_color], dpr=dpr)
                    self.assertEqual((result["width"], result["height"]), (280 * dpr, layout["height"] * dpr))
                    cover, footer = result["spans"]
                    self.assertEqual((cover["first"], cover["size"]), (layout["coverTop"] * dpr, 84 * dpr))
                    self.assertEqual((footer["first"], footer["size"]), (layout["footerTop"] * dpr, 18 * dpr))

        load_states = source.evaluate("""async article => {
          const preview = article.querySelector('[data-testid="card.wrapper"]');
          const populated = preview.innerHTML;
          preview.innerHTML = "<div>Loading</div>";
          preview.setAttribute("aria-busy", "true");
          const pending = xShotReadPost(article).needsLoad;
          setTimeout(() => {
            preview.innerHTML = populated;
            preview.removeAttribute("aria-busy");
          }, 50);
          const loaded = await xShotLoadPost(article, new AbortController().signal);
          return [pending, loaded.needsLoad];
        }""")
        self.assertEqual(load_states, [True, False])

    def test_long_article_retains_quote_link_and_footer_at_fractional_dpr(self):
        for theme, paper, ink, scale in [("light", "white", "black", 1.25), ("dark", "black", "white", 1.5)]:
            with self.subTest(theme=theme, scale=scale):
                context = self.browser.new_context(device_scale_factor=scale, color_scheme=theme)
                self.addCleanup(context.close)
                page = context.new_page()
                page.set_content(f"""<style>
                  body {{margin:0;background:{paper};color:{ink};font:16px/20px sans-serif}}
                  article {{width:320px}}
                </style><main data-testid="primaryColumn"><article data-testid="tweet">
                  <header data-testid="User-Name">Alice @alice</header>
                  <a href="https://x.com/alice/status/42"><time>Today</time></a>
                  <div data-testid="tweetText">{"Article line<br>" * 60}Article end</div>
                  <div data-slot="embedded-tweet-frame" role="link" data-href="https://x.com/b/status/43">
                    <div data-testid="tweetText" style="background:#13a459">Quoted post</div>
                  </div>
                  <div data-testid="card.wrapper" style="background:#b54420">
                    <a href="https://example.org">Link preview</a>
                  </div>
                  <div role="group" style="background:#3951ad">Interactions</div>
                </article></main>""")
                page.add_script_tag(path=ROOT / "post-snapshot.js")
                article = page.locator("article")
                dpr = page.evaluate("devicePixelRatio")
                self.assertAlmostEqual(dpr, scale, places=2)
                post = article.evaluate("el => xShotReadPost(el)")
                self.assertIn("Article end", str(post["render"]["root"]))
                colors = [(19, 164, 89), (181, 68, 32), (57, 81, 173)]
                png = self.render([post], theme=theme, scan_colors=colors, dpr=dpr)
                self.assertEqual(png["imageWidth"], round(320 * scale))
                self.assertAlmostEqual(png["imageHeight"], article.bounding_box()["height"] * scale, delta=1)
                previous = 1200 * scale
                for span in png["spans"]:
                    self.assertGreater(span["size"], 16 * scale)
                    self.assertGreater(span["first"], previous)
                    previous = span["last"]

    def test_declared_photo_is_fetched_and_drawn_without_mounting_an_image(self):
        self.page.set_content(f"""<article style="width:220px">
          <a href="https://x.com/alice/status/42"><time>Today</time></a>
          <a href="https://x.com/alice/status/42/photo/1">
            <div data-testid="tweetPhoto" data-src="{PHOTO}"></div>
          </a></article>""")
        self.page.add_script_tag(path=ROOT / "post-snapshot.js")
        post = self.page.locator("article").evaluate("el => xShotReadPost(el)")
        self.assertFalse(post["needsLoad"])
        self.assertEqual(self.page.locator("article img").count(), 0)
        result = self.render([post], scan_colors=[(17, 211, 52), (24, 79, 236)])
        self.assertEqual(self.requests, [PHOTO])
        for span in result["spans"]:
            self.assertGreater(span["size"], 20)

    def test_invisible_photo_and_remounted_photo_reach_png_pixels(self):
        self.page.add_script_tag(path=ROOT / "post-snapshot.js")
        for mode in ["opacity:0", "visibility:hidden", "remount", "removed"]:
            with self.subTest(mode=mode):
                self.page.set_content(f"""<article style="width:220px">
                  <a href="https://x.com/alice/status/42"><time>Today</time></a>
                  <div data-testid="tweetText">Body</div>
                  <a href="https://x.com/alice/status/42/photo/1" id="pic">
                    <img style="{mode}" src="{PHOTO}">
                  </a></article>""")
                post = self.page.locator("article").evaluate("""(el,mode) => {
                  if (mode.includes(":")) return xShotReadPost(el);
                  const more = document.createElement("button");
                  more.dataset.testid = "tweetTextShowMore";
                  more.textContent = "Show more";
                  more.onclick = () => {
                    more.remove();
                    const old = el.querySelector("#pic");
                    old.remove();
                    if (mode === "remount") setTimeout(() => el.append(old.cloneNode(true)), 80);
                  };
                  el.append(more);
                  return xShotLoadPost(el, new AbortController().signal, {workPostId:"42"});
                }""", mode)
                if mode == "removed":
                    self.assertTrue(post["needsLoad"])
                    self.assertEqual(post["loadIssue"], "media")
                    self.assertFalse(post["images"])
                    continue
                self.assertFalse(post["needsLoad"])
                result = self.render([post], scan_colors=[(17, 211, 52), (24, 79, 236)])
                for span in result["spans"]:
                    self.assertGreater(span["size"], 20)

    def test_background_png_preserves_four_photo_grid_with_padding(self):
        tiles = [(217, 51, 75), (37, 153, 87), (28, 122, 210), (233, 157, 35)]
        photos = "".join(
            f'<a href="https://x.com/space/status/28/photo/{i + 1}">'
            f'<img src="{image_data(80 + i * 15, [(45 + i * 5, color)])}"></a>'
            for i, color in enumerate(tiles)
        )
        self.page.set_content(f"""<style>
          body {{ margin: 0; background: #000; color: #fff }}
          article {{ width: 280px; box-sizing: border-box; padding: 12px; font: 16px/20px sans-serif }}
          .grid {{ display: grid; grid-template-columns: repeat(2, minmax(0,1fr)); gap: 4px }}
          .grid img {{ display: block; width: 100%; height: 96px; object-fit: cover }}
        </style><article>
          <header><a href="https://x.com/space/status/28"><time>Today</time></a></header>
          <div data-testid="tweetText">Four photos</div><div class="grid">{photos}</div>
        </article>""")
        self.page.add_script_tag(path=ROOT / "post-snapshot.js")
        article = self.page.locator("article")
        snapshot = article.evaluate("""async article => {
          await Promise.all([...article.querySelectorAll("img")].map(img => img.decode()));
          return xShotReadPost(article);
        }""")
        self.assertFalse(snapshot["needsLoad"])
        self.assertEqual(len(snapshot["images"]), 4)
        height = article.bounding_box()["height"]
        for dpr in (1, 1.25, 1.5, 2):
            for x, colors in [(0.25, [tiles[0], tiles[2]]), (0.75, [tiles[1], tiles[3]])]:
                result = self.render([snapshot], theme="dark", scan_colors=colors, scan_x=x, dpr=dpr, card_padding=True)
                self.assertEqual((result["width"], result["height"]), (320 * dpr, (height + 40) * dpr))
                first, second = result["spans"]
                self.assertEqual([first["size"], second["size"]], [96 * dpr, 96 * dpr])
                self.assertEqual(first["rowWidth"], second["rowWidth"])
                self.assertEqual(second["first"] - first["last"] - 1, 4 * dpr)

    def test_full_photos_in_original_reply_and_quote_order(self):
        red, gold = (201, 20, 48), (239, 175, 24)
        green, blue = (17, 211, 52), (24, 79, 236)
        purple = (146, 29, 190)
        quote = post(id="3", name="Quoted account", text="引用 · quoted post", images=[
            {"src": image_data(100, [(100, purple)]), "alt": "Quoted image"}
        ])
        result = self.render([
            post(text='原帖 <img src="https://outside.test/text"> 👩🏿‍💻', images=[
                {"src": image_data(240, [(48, red), (48, gold)]), "alt": "Photo one"},
                {"src": PHOTO, "alt": "Photo two"},
            ]),
            post(id="2", name="Reply account", text="Reply · 回复", quote=quote),
        ], scan_colors=[red, gold, green, blue, purple])
        self.assertTrue(result["ok"] and result["png"])
        self.assertEqual((result["width"], result["height"]), (result["imageWidth"], result["imageHeight"]))
        self.assertFalse(result["scaled"])
        previous_bottom = 0
        for span in result["spans"]:
            self.assertGreater(span["size"], 50)
            self.assertGreater(span["first"], previous_bottom)
            previous_bottom = span["last"]
        self.assertLess(previous_bottom, result["height"])
        self.assertEqual(self.requests, [PHOTO])

    def test_large_source_image_keeps_its_aspect_ratio(self):
        teal = (13, 153, 135)
        result = self.render([post(images=[
            {"src": image_data(1800, [(900, teal)]), "alt": "Landscape photo"}
        ])], scan_colors=[teal])
        span = result["spans"][0]
        self.assertGreater(span["size"], 100)
        self.assertLess(span["rowWidth"], result["width"] - 20)
        self.assertAlmostEqual(span["rowWidth"] / span["size"], 2, delta=0.02)

    def test_renders_when_decode_promises_stall_like_a_chrome_offscreen_document(self):
        self.check_renderer_exists()
        self.assertTrue(self.page.evaluate("""async (post) => {
          const originalDecode = HTMLImageElement.prototype.decode;
          const controller = new AbortController();
          HTMLImageElement.prototype.decode = () => new Promise(() => {});
          let timer;
          try {
            const render = xShotRenderPostSnapshot({theme: "light", posts: [post]}, controller.signal);
            return await Promise.race([
              render.then(result => result.ok && result.blob.type === "image/png"),
              new Promise(resolve => {timer = setTimeout(() => resolve(false), 2000);})
            ]);
          } finally {
            clearTimeout(timer);
            controller.abort();
            HTMLImageElement.prototype.decode = originalDecode;
          }
        }""", post(images=[{"src": image_data(100, [(100, (13, 153, 135))]), "alt": "Photo"}])),
                        "rendering should complete without an Image.decode() promise")

    def test_dark_theme_and_long_translated_text_are_preserved(self):
        sample = "香港・テスト · اختبار 🏳️‍🌈 — " + "abcdef" * 45
        base = self.render([post()])
        dark = self.render([post()], theme="dark")
        translated = self.render([post(text=sample, translation="\n".join([sample] * 22))], theme="dark")
        self.assertGreater(sum(base["paper"][:3]), sum(dark["paper"][:3]) + 250)
        self.assertGreater(translated["height"], dark["height"] + 1400)
        self.assertEqual(translated["width"], dark["width"])
        self.assertFalse(translated["scaled"])

    def test_very_long_text_scales_with_ending_photo(self):
        pink = (238, 32, 191)
        result = self.render([post(
            text="Tall post line 123456789\n" * 1350 + "The last line",
            images=[{"src": image_data(90, [(70, pink)]), "alt": "Last photo"}]
        )], scan_colors=[pink])
        self.assertTrue(result["ok"] and result["png"] and result["scaled"])
        self.assertLessEqual(max(result["width"], result["height"]), 16000)
        self.assertLessEqual(result["width"] * result["height"], 100_000_000)
        self.assertGreater(result["spans"][0]["size"], 50)
        self.assertGreater(result["spans"][0]["first"], result["height"] * 0.95)

    def test_rejects_unavailable_or_untrusted_photo(self):
        self.check_renderer_exists()
        forbidden = ["http://pbs.twimg.com/insecure.png", "https://pbs.twimg.com.outside.test/example.png",
                     "https://user@pbs.twimg.com/image.png", "https://pbs.twimg.com:444/image.png",
                     "data:image/svg+xml,%3Csvg%3E%3C/svg%3E",
                     "data:image/png;base64,YmFk", PHOTO + "?404", PHOTO + "?redirect"]
        for source in forbidden:
            with self.subTest(source=source):
                self.assertTrue(self.page.evaluate("""async (snapshot) => {
                  try {
                    const result = await xShotRenderPostSnapshot(snapshot, new AbortController().signal);
                    return result?.ok === false;
                  } catch (error) { return Boolean(error.message); }
                }""", {"theme": "light", "posts": [post(images=[{"src": source, "alt": ""}])]}))
        self.assertEqual(self.requests, [PHOTO + "?404", PHOTO + "?redirect"])

    def test_aborted_job_does_not_request_media(self):
        self.check_renderer_exists()
        self.assertTrue(self.page.evaluate("""async (post) => {
          const controller = new AbortController();
          controller.abort();
          try {
            const result = await xShotRenderPostSnapshot({theme: "light", posts: [post]}, controller.signal);
            return result?.ok === false;
          } catch (error) { return error.name === "AbortError"; }
        }""", post(images=[{"src": PHOTO, "alt": ""}])))
        self.assertEqual(self.requests, [])

    def test_cancel_during_photo_fetch_allows_the_next_render(self):
        self.check_renderer_exists()
        with self.page.expect_request(PHOTO + "?pending"):
            self.page.evaluate("""(post) => {
              window.cancelRender = new AbortController();
              window.canceledRender = xShotRenderPostSnapshot(
                {theme: "light", posts: [post]}, cancelRender.signal
              ).then(() => false, error => error.name === "AbortError");
            }""", post(images=[{"src": PHOTO + "?pending", "alt": ""}]))
        self.assertTrue(self.page.evaluate("() => { cancelRender.abort(); return canceledRender; }"))
        self.assertTrue(self.render([post(images=[{"src": PHOTO, "alt": ""}])])["ok"])
        self.assertEqual(self.requests, [PHOTO + "?pending", PHOTO])

    def test_faithful_dom_mode_preserves_dim_background_photo_and_quote_replacement(self):
        self.check_renderer_exists()
        dim_bg = "rgb(21, 32, 43)"
        result = self.render([{
            "id": "1",
            "quoteReplaced": True,
            "quote": {
                "id": "2",
                "render": {
                    "width": 400,
                    "background": dim_bg,
                    "styles": [
                        "display:flex;flex-direction:column;width:400px;background-color:rgb(25, 39, 52);padding:12px",
                        "width:400px;height:60px;background-color:rgb(24, 79, 236)"
                    ],
                    "pseudos": [],
                    "defs": [],
                    "fonts": [],
                    "root": {
                        "t": "article", "s": 0,
                        "c": [{"t": "div", "s": 1}]
                    }
                }
            },
            "render": {
                "width": 500,
                "background": dim_bg,
                "styles": [
                    f"display:flex;flex-direction:column;width:500px;padding:16px;background-color:{dim_bg};color:rgb(247, 249, 249)",
                    f"width:468px;height:84px;background-image:url(\"{PHOTO}\");background-size:100% 100%;background-repeat:no-repeat",
                    "width:468px;border:1px solid rgb(56, 68, 77)",
                    'content:"·";color:rgb(139, 152, 165)'
                ],
                "pseudos": [[1, "before", 3]],
                "defs": [],
                "fonts": [],
                "root": {
                    "t": "article", "s": 0,
                    "c": [
                        {"t": "span", "p": 1, "c": ["Post"]},
                        {"t": "div", "s": 1},
                        {"t": "div", "s": 2, "q": 1, "c": ["Stale quote"]}
                    ]
                }
            }
        }], theme="dark", scan_colors=[(17, 211, 52), (24, 79, 236)])
        self.assertTrue(result["ok"] and result["png"])
        self.assertEqual(tuple(result["paper"][:3]), (21, 32, 43))
        self.assertGreater(result["spans"][0]["size"], 30)
        self.assertGreater(result["spans"][1]["size"], 50)
        self.assertEqual(self.requests, [PHOTO])

    def test_smart_gallery_compacts_nine_portraits_without_reordering(self):
        colors = [(30 + i * 20, 105, 140) for i in range(9)]
        photos = "".join(f'<a href="https://x.com/editor/status/42/photo/{i}">'
                         f'<img src="{image_data(60, [(100, color)])}"></a>'
                         for i, color in enumerate(colors, 1))
        self.page.add_script_tag(path=ROOT / "post-snapshot.js")
        for kind in ("carousel", "grid"):
            with self.subTest(kind=kind):
                self.page.set_content(f"""<style>
                  article {{width:360px}} .carousel {{display:flex;overflow-x:auto}}
                  .carousel a {{flex:none;width:360px}} .grid {{display:grid;grid-template-columns:1fr 1fr}}
                  img {{width:100%;height:auto;display:block}}
                  header,footer {{height:30px;line-height:30px}}
                </style><article><header><a href="https://x.com/editor/status/42"><time>Author</time></a></header>
                  <div class="{kind}">{photos}</div><footer>Likes</footer></article>""")
                smart, original = self.page.locator("article").evaluate("""async article => {
                  await Promise.all([...article.querySelectorAll("img")].map(img => img.decode()));
                  return [xShotReadPost(article), xShotReadPost(article, {galleryLayout:"original"})];
                }""")
                self.assertFalse(smart["needsLoad"])
                previous = self.render([original], dpr=1)
                for col in range(3):
                    result = self.render([smart], scan_colors=colors[col::3], scan_x=(col+.5)/3, dpr=1)
                    self.assertEqual(result["width"], previous["width"])
                    self.assertLess(result["height"], previous["height"] * .6)
                    for row, span in enumerate(result["spans"]):
                        self.assertAlmostEqual(span["first"], 42 + 200 * row, delta=2)
                        self.assertAlmostEqual(span["size"], 198, delta=2)

    def test_lazy_portraits_remeasure_before_export_and_wide_last_slide_fills_row(self):
        colors = [(20 + 15*i, 88, 167) for i in range(13)]
        slides = "".join(f'<a href="https://x.com/editor/status/42/photo/{i+1}">'
                         f'<img src="{image_data(160 if i == 12 else 56, [(100, color)])}"></a>'
                         for i, color in enumerate(colors))
        self.page.set_content(f"""<style>
          body {{margin:0}} article {{width:360px}} .strip {{display:flex;overflow-x:auto}}
          .strip a {{flex:none;width:360px}} .strip img {{width:100%;height:100px}}
        </style><article><a href="https://x.com/editor/status/42"><time>Author</time></a>
          <div class="strip">{slides}</div><footer>Like</footer></article>""")
        self.page.add_script_tag(path=ROOT / "post-snapshot.js")
        post = self.page.locator("article").evaluate("""async article => {
          for (const img of article.querySelectorAll(".strip img")) {
            Object.defineProperty(img, "naturalWidth", {value:0});
            Object.defineProperty(img, "naturalHeight", {value:0});
          }
          return xShotLoadPost(article, new AbortController().signal);
        }""")
        self.assertFalse(post["needsLoad"])
        self.assertEqual(len(post["images"]), 13)
        for col in range(3):
            result = self.render([post], scan_colors=colors[col:12:3]+[colors[-1]], scan_x=(col+.5)/3, dpr=1)
            previous = 0
            for span in result["spans"][:-1]:
                self.assertGreater(span["first"], previous)
                self.assertAlmostEqual(span["size"], 212, delta=2)
                self.assertAlmostEqual(span["rowWidth"], 119, delta=2)
                previous = span["last"]
            wide = result["spans"][-1]
            self.assertGreater(wide["first"], previous)
            self.assertEqual(wide["rowWidth"], 360)
            self.assertAlmostEqual(wide["size"], 225, delta=2)

    def test_smart_rows_use_intrinsic_ratios_and_fill_width(self):
        self.page.add_script_tag(path=ROOT / "post-snapshot.js")
        for sizes, expected in [
            ([(20, 100), (25, 100)], [2]),
            ([(400, 100), (60, 100), (60, 100), (60, 100)], [1, 3]),
            ([(60, 100)] * 4, [2, 2]),
            ([(180, 100)] * 4, [2, 2]),
            ([(320, 100)] * 4, [1, 1, 1, 1]),
        ]:
            with self.subTest(sizes=sizes):
                items = [dict(width=w, height=h, src=image_data(w, [(h, (10+i, 180, 90))]))
                         for i, (w,h) in enumerate(sizes)]
                rows = self.page.evaluate("""async items => {
                  const gallery = xShotBuildGallery(items);
                  gallery.style.width = "540px";
                  document.body.append(gallery);
                  await Promise.all([...gallery.querySelectorAll("img")].map(img => img.decode()));
                  const rows = [...gallery.children].map(row => [...row.children].map(img => {
                    const {width, height} = img.getBoundingClientRect();
                    return [width, height, img.naturalWidth / img.naturalHeight];
                  }));
                  gallery.remove();
                  return rows;
                }""", items)
                self.assertEqual([len(row) for row in rows], expected)
                for row in rows:
                    self.assertAlmostEqual(sum(w for w,h,r in row) + 2*(len(row)-1), 540, delta=.1)
                    for width, height, ratio in row:
                        self.assertAlmostEqual(width, height * ratio, delta=.1)
                        self.assertAlmostEqual(height, row[0][1], delta=.2)

    def test_smart_gallery_mixed_sizes_and_order(self):
        self.page.add_script_tag(path=ROOT / "post-snapshot.js")
        self.page.evaluate("""() => {
          for (let n = 2; n <= 40; n++) {
            const items = Array.from({length:n}, (_,i) => ({
              src:"", alt:String(i), width:[2,1,3,4,1][i%5], height:[3,1,2,1,5][i%5]
            }));
            const gallery = xShotBuildGallery(items);
            document.body.append(gallery);
            const images = [...gallery.querySelectorAll("img")];
            if (images.length !== n || images.some((img,i) => img.alt !== String(i) ||
                getComputedStyle(img).objectFit !== "contain" || !img.offsetWidth || !img.offsetHeight))
              throw Error("Missing or reordered photo at count " + n);
            if (gallery.scrollWidth > gallery.clientWidth + 1) throw Error("Horizontal overflow");
            gallery.remove();
          }
        }""")

    def test_timeline_avatar_column_shrinks_with_compact_gallery(self):
        avatar, footer = (191, 20, 73), (31, 147, 121)
        photos = [(90, 120), (160, 120), (160, 120)]
        slides = ''.join(
            f'<a href="https://x.com/example/status/42/photo/{i}">'
            f'<img src="{image_data(w, [(h, (50, 75, i * 60))])}"></a>'
            for i, (w, h) in enumerate(photos, 1))
        self.page.set_content(f"""<style>
          .px-horizontal {{width:566px;padding:12px 16px;border-bottom:1px solid #333}}
          .row {{display:flex;gap:8px}}
          .rail {{display:flex;flex-direction:column;align-self:stretch;width:40px;flex-shrink:0}}
          [data-post-avatar] {{width:40px;height:40px;background:rgb{avatar}}}
          .content {{display:flex;flex:1;min-width:0;flex-direction:column;gap:12px}}
          header {{height:64px;line-height:32px}}
          .track {{display:flex;overflow-x:auto;height:352px}}
          .track a {{flex:none;width:264px}}
          .track img {{width:100%;height:100%;object-fit:cover}}
          footer {{height:20px;background:rgb{footer}}}
        </style><div class="px-horizontal py-vertical"><article><div class="row">
          <div class="rail"><div data-post-avatar></div></div>
          <div class="content">
            <header><a href="https://x.com/example/status/42"><time>6h</time></a>
              <div data-testid="tweetText">Translated post</div></header>
            <div class="track">{slides}</div>
            <footer role="group" aria-label="380 likes"></footer>
          </div>
        </div></article></div>""")
        self.page.add_script_tag(path=ROOT / "dom-shared.js")
        self.page.add_script_tag(path=ROOT / "post-snapshot.js")
        post = self.page.locator("article").evaluate("""async article => {
          await Promise.all([...article.querySelectorAll('img')].map(img => img.decode()));
          return xShotReadPost(article);
        }""")
        self.assertFalse(post["needsLoad"])
        self.assertEqual(self.page.locator(".rail").evaluate("rail => rail.clientHeight"), 460)
        for scale in (1, 2):
            with self.subTest(dpr=scale):
                result = self.render([post], scan_colors=[footer], dpr=scale)
                bar = result["spans"][0]
                self.assertEqual(result["width"], 598 * scale)
                self.assertAlmostEqual(bar["size"], 20 * scale, delta=2)
                self.assertAlmostEqual(result["height"] - bar["last"] - 1, 13 * scale, delta=2)
                icon = self.render([post], scan_colors=[avatar], scan_x=0.06, dpr=scale)
                self.assertAlmostEqual(icon["spans"][0]["size"], 40 * scale, delta=2)

    def test_mixed_video_carousel_replaces_entire_ratio_box_and_keeps_footer(self):
        colors = [(192, 30, 34), (30, 192, 42), (33, 42, 192), (194, 165, 45), (160, 40, 170)]
        sources = [image_data(90, [(120, color)]) for color in colors]
        footer = (12, 128, 136)
        slides = ''.join(
            (f'<div><div class="player"><video poster="{src}"></video><div role="group"></div></div>'
             + (f'<img src="{src}">' if i > 1 else '') + '</div>')
            if i <= 3 else f'<div><a href="https://x.com/a/status/42/photo/{i}"><img src="{src}"></a></div>'
            for i, src in enumerate(sources, 1))
        self.page.set_content(f"""<style>
          article {{width:320px;display:flex;flex-direction:column}}
          .ratio {{position:relative;height:0;padding-bottom:80%}}
          .absolute {{position:absolute;inset:0}}
          .track {{overflow-x:auto;display:flex;gap:4px;height:100%}}
          .track > div {{flex:0 0 180px;position:relative}}
          img,video,.track a {{display:block;width:180px;height:240px}}
          .player {{position:absolute;inset:0;overflow:hidden}}
          .player [role=group] {{width:380px}}
          footer {{height:30px;background:rgb{footer}}}
        </style><article>
          <div data-testid="tweetText">Before media</div>
          <div class="ratio"><div class="absolute"><div class="track">{slides}</div></div></div>
          <a href="https://x.com/a/status/42">21:05</a>
          <footer role="group"><button data-engagement-action="like">42</button></footer>
        </article>""")
        self.page.add_script_tag(path=ROOT / "dom-shared.js")
        self.page.add_script_tag(path=ROOT / "post-snapshot.js")
        self.page.evaluate("Promise.all([...document.images].map(img => img.decode()))")
        for loader in ("xShotReadPost", "xShotLoadPost"):
            for layout in ("smart", "original"):
                with self.subTest(loader=loader, layout=layout):
                    post = self.page.locator("article").evaluate("""(article, [loader, galleryLayout]) => {
                      const options = {galleryLayout};
                      return loader === "xShotReadPost" ? xShotReadPost(article, options)
                        : xShotLoadPost(article, new AbortController().signal, options);
                    }""", [loader, layout])
                    self.assertFalse(post["needsLoad"])
                    self.assertEqual([item["src"] for item in post["images"]], sources)
                    root = str(post["render"]["root"])
                    self.assertIn('21:05', root)
                    for src in sources:
                        self.assertEqual(root.count(src), 1)
                    result = self.render([post], scan_colors=[*colors, footer], scan_x=0.25, dpr=1)
                    last = result["spans"][-1]
                    self.assertGreater(last["size"], 20)
                    self.assertGreater(last["first"], 280)
                    self.assertGreater(result["height"], last["last"])
                    self.assertEqual(self.page.locator("article video").count(), 3)

    def test_detail_carousel_png_keeps_author_above_photos(self):
        author = (205, 55, 95)
        photos = [(17, 211, 52), (24, 79, 236)]
        slides = "".join(
            f'<a href="https://x.com/example/status/42/photo/{index}">'
            f'<img src="{image_data(160, [(64, color)])}"></a>'
            for index, color in enumerate(photos, 1)
        )
        self.page.set_content(f"""<style>
          body {{ margin: 0; background: #000; color: white }}
          article {{ width: 160px }}
          #gallery-author {{ height: 40px; background: rgb{author}; color: white }}
          .slides {{ display: flex; width: 160px; overflow-x: auto }}
          .slides a {{ flex: none; display: block; width: 160px }}
          .slides img {{ display: block; width: 160px; height: 64px }}
        </style><article>
          <div>
            <div id="gallery-author" data-slot="post-author">
              <a data-post-avatar href="https://x.com/example">Detail author</a>
              <a href="https://x.com/example">@example</a>
            </div>
            <div class="slides" role="group">{slides}</div>
          </div>
          <a href="https://x.com/example/status/42"><time>Today</time></a>
          <div role="group"><button data-testid="like">5</button></div>
        </article>""")
        self.page.add_script_tag(path=ROOT / "post-snapshot.js")
        card = self.page.locator("article")
        self.page.locator(".slides").evaluate("slides => { slides.scrollLeft = 40; }")
        post = card.evaluate("""async article => {
          await Promise.all([...article.querySelectorAll("img")].map(img => img.decode()));
          return xShotReadPost(article);
        }""")
        self.assertFalse(post["needsLoad"])
        self.assertEqual(len(post["images"]), len(photos))
        self.assertEqual(self.page.locator(".slides").evaluate("slides => [slides.scrollLeft, slides.style.display]"), [40, ""])

        for sample, photo in zip((0.25, 0.75), photos):
            with self.subTest(photo=photo):
                result = self.render([post], theme="dark", scan_colors=[author, photo], scan_x=sample)
                author_span, photo_span = result["spans"]
                self.assertGreater(author_span["size"], 20)
                self.assertGreater(photo_span["size"], 25)
                self.assertLess(author_span["last"], photo_span["first"])
        self.assertTrue(self.page.locator("#gallery-author").is_visible())

    def test_main_post_reload_places_all_quoted_carousel_photos_in_png(self):
        red, cyan = (220, 32, 60), (17, 170, 232)
        first = image_data(120, [(60, red)])
        second = image_data(120, [(60, cyan)])
        self.page.set_content(f"""<style>
          body {{ margin: 0; background: #000; color: #fff }}
          article {{ width: 120px }}
          .slides {{ display: flex; width: 120px; overflow-x: auto; overflow-y: hidden }}
          .slides a {{ flex: none; width: 120px; display: block }}
          .slides img {{ display: block; width: 120px; height: 60px }}
        </style><article id="main-post">
          <a href="https://x.com/main/status/12"><time>Today</time></a>
          <div data-testid="tweetText">Short…</div>
          <button data-testid="tweet-text-show-more-link"
            onclick="this.previousElementSibling.textContent='Full post'; this.remove()">Show more</button>
          <div data-slot="embedded-tweet-frame" role="link" data-href="https://x.com/quoted/status/34">
            <article><div data-testid="tweetText">Quoted post</div>
              <div class="slides">
                <a href="https://x.com/quoted/status/34/photo/1"><img src="{first}"></a>
                <a href="https://x.com/quoted/status/34/photo/2"><img src="{second}"></a>
              </div>
            </article>
          </div>
        </article>""")
        self.page.add_script_tag(path=ROOT / "post-snapshot.js")
        post = self.page.locator("#main-post").evaluate("post => xShotLoadPost(post, new AbortController().signal)")
        self.assertFalse(post["needsLoad"])
        self.assertFalse(post["quote"]["needsLoad"])
        self.assertEqual([image["src"] for image in post["quote"]["images"]], [first, second])
        self.assertEqual(self.page.locator(".slides").evaluate("slides => [slides.scrollLeft, slides.style.display]"), [0, ""])
        for sample, color in [(0.25, red), (0.75, cyan)]:
            result = self.render([post], theme="dark", scan_colors=[color], scan_x=sample)
            self.assertGreater(result["spans"][0]["size"], 25, f"Missing quote image with color {color}")

    def test_dom_snapshot_keeps_zero_width_and_visible_borders(self):
        self.page.set_content("""<style>
          body { margin: 0; background: #000 }
          article, article div, article div::before {
            display: block; box-sizing: border-box; border: 0 solid rgb(177, 179, 183);
          }
          article { width: 220px; background: #000; color: rgb(177, 179, 183) }
          .body { min-height: 45px; border-bottom: 1px solid rgb(107, 122, 135) }
          .body::before { content: ""; height: 8px; background: #000 }
        </style><article id="card"><div class="body" data-testid="tweetText">Post</div></article>""")
        self.page.add_script_tag(path=ROOT / "post-snapshot.js")
        post = self.page.evaluate("xShotReadPost(document.querySelector('#card'))")
        result = self.render([post], theme="dark", scan_colors=[(177, 179, 183), (107, 122, 135)])
        self.assertEqual(tuple(result["paper"][:3]), (0, 0, 0))
        ghost, separator = result["spans"]
        self.assertLess(ghost["rowWidth"], 400)
        self.assertEqual(separator["size"], 2)

    def test_dom_snapshot_keeps_inherited_dark_theme_text_readable(self):
        self.page.set_content("""<style>
          body { margin: 0; background: #000 }
          article { display: flex; flex-direction: column; width: 220px; background: #000; color: rgb(231, 233, 234) }
          button, .body {
            display: block; width: 100%; border: 0; padding: 0; background: #000;
            font: 34px/1.2 monospace; text-align: center;
          }
          button { color: inherit }
          .body { -webkit-text-fill-color: rgb(22, 24, 28) }
          .body span { color: rgb(237, 187, 88); -webkit-text-fill-color: currentColor }
        </style><article id="card">
          <button>█████</button>
          <div class="body" data-testid="tweetText"><span>█████</span></div>
        </article>""")
        self.page.add_script_tag(path=ROOT / "post-snapshot.js")
        post = self.page.evaluate("xShotReadPost(document.querySelector('#card'))")
        result = self.render([post], theme="dark", scan_colors=[(231, 233, 234), (237, 187, 88)])
        self.assertGreater(result["spans"][0]["size"], 10)
        self.assertGreater(result["spans"][1]["size"], 10)

    def test_dom_snapshot_keeps_annotated_author_clear_of_body(self):
        self.page.set_content("""<style>
          body { margin: 0; background: #000 }
          article { width: 300px; padding-inline-start: 48px; box-sizing: border-box;
            display: flex; flex-direction: column; gap: 2px; font: 15px/20px sans-serif }
          .header, .profile, .name-row { display: flex; align-items: flex-start; gap: 8px }
          .profile { margin-left: -48px; margin-bottom: -20px }
          .avatar { display: block; width: 40px; height: 40px; background: #444 }
          .name { display: block; min-width: 132px; background: rgb(203, 80, 42); color: black }
          .whitespace-pre-wrap { white-space: pre-wrap; background: rgb(11, 125, 203) }
          .annotated [data-furifont-tight] { line-height: 27.75px }
        </style><article class="annotated">
          <div class="header">
            <div class="profile">
              <a class="avatar" href="https://x.com/example" aria-label="Avatar"></a>
              <div class="name-row">
                <a class="name" href="https://x.com/example">
                  <span data-furifont-japanese data-furifont-tight>ことね</span>
                </a>
                <a href="https://x.com/example">@example</a>
              </div>
            </div>
          </div>
          <div dir="auto" lang="ja" class="whitespace-pre-wrap"><span data-furifont-tight>お店だな</span></div>
        </article>""")
        self.page.add_script_tag(path=ROOT / "post-snapshot.js")
        positions = """() => {
          const name = document.querySelector(".name").getBoundingClientRect();
          const body = document.querySelector("[dir=auto]").getBoundingClientRect();
          return {nameTop: name.top, nameBottom: name.bottom, bodyTop: body.top};
        }"""
        for annotated in (True, False):
            with self.subTest(annotated=annotated):
                self.page.evaluate("(value) => document.querySelector('article').classList.toggle('annotated', value)",
                                   annotated)
                source = self.page.evaluate(positions)
                if annotated:
                    self.assertLess(source["bodyTop"], source["nameBottom"], "Fixture must reproduce the overlap")
                post = self.page.evaluate("xShotReadPost(document.querySelector('article'))")
                result = self.render([post], theme="dark", scan_colors=[(203, 80, 42), (11, 125, 203)])
                author, body = result["spans"]
                self.assertGreater(author["size"], 35)
                self.assertGreater(body["size"], 35)
                self.assertGreaterEqual(body["first"] - author["last"], 4)
                if not annotated:
                    self.assertEqual(body["first"], round(source["bodyTop"] * 2))
                self.assertEqual(self.page.evaluate(positions), source)

    def test_detail_png_omits_reply_composer_and_its_height(self):
        self.page.set_content("""<style>
          body { margin: 0; background: black }
          .px-horizontal.py-vertical { width: 280px; padding: 12px; box-sizing: border-box }
          .details { display: flex; flex-direction: column; gap: 8px; background: black; font: 16px/20px Arial }
          .actions { display: flex; align-items: center; height: 26px; background: rgb(17, 211, 52) }
          .related { height: 20px; background: rgb(24, 79, 236) }
          .reply-controls { min-height: 65px; margin: 0; background: rgb(220, 40, 130) }
          .border-t { border-top: 1px solid gray }
        </style><div class="px-horizontal py-vertical" id="card"><article><div class="details">
          <div data-testid="tweetText">Post content</div>
          <div class="actions" role="group"><button data-engagement-action="reply">2</button></div>
          <div class="related">Related · <a href="/user/status/123/quotes">View quotes</a></div>
        </div></article></div>""")
        self.page.evaluate("window.chrome = {runtime: {onMessage: {addListener() {}}}}")
        self.page.add_script_tag(path=ROOT / "dom-shared.js")
        self.page.add_script_tag(path=ROOT / "post-snapshot.js")
        self.page.add_script_tag(path=ROOT / "content.js")
        snapshot = "xShotReadPost(document.querySelector('article'))"
        colors = [(17, 211, 52), (24, 79, 236), (220, 40, 130)]
        original = self.render([self.page.evaluate(snapshot)], theme="dark", scan_colors=colors, scan_x=0.8)
        self.assertGreater(original["spans"][0]["size"], 30)
        self.assertGreater(original["spans"][1]["size"], 30)

        for layout in ("form", "formless", "display-contents", "earlier-hidden-form", "collapsed", "avatar-sibling", "avatar-only", "split-divider"):
            with self.subTest(layout=layout):
                self.page.locator(".details").evaluate("""(post, layout) => {
                  const editor = '<textarea aria-label="发布你的回复" placeholder="发布你的回复">Unsent draft</textarea>';
                  const submit = '<button slot="xds-button" type="button">回复</button>';
                  const avatar = '<div data-testid="UserAvatar-Container-me">Reply avatar</div>';
                  const controls = layout === "avatar-only"
                    ? avatar
                    : layout === "avatar-sibling"
                    ? avatar + '<form class="reply-controls">' + editor + submit + '</form>'
                    : layout === "collapsed"
                    ? '<div class="reply-controls"><span>发布你的回复</span><div>' + submit + '</div></div>'
                    : layout === "formless"
                    ? '<div class="reply-controls cursor-text"><span>My avatar</span><div>' + editor + submit + '</div></div>'
                    : '<form class="reply-controls">' + editor + submit + '</form>';
                  if (layout === "earlier-hidden-form") {
                    post.insertAdjacentHTML("afterbegin", '<form hidden><textarea>Hidden draft</textarea></form>');
                  }
                  if (layout === "split-divider") {
                    post.insertAdjacentHTML("beforeend",
                      '<div id="separator" class="border-t"></div><div id="reply-user">' + avatar + '</div>' +
                      '<div id="composer">' + controls + '</div>');
                    return;
                  }
                  const style = layout === "display-contents" ? ' style="display:contents"' : '';
                  post.insertAdjacentHTML("beforeend",
                    '<div id="composer"' + style + '><div class="-mx-horizontal"><div class="border-divider border-t"></div></div>' +
                    '<div>' + controls + '</div></div>');
                }""", layout)
                try:
                    source_height = self.page.locator("#card").bounding_box()["height"]
                    captured = self.page.evaluate(snapshot)
                    result = self.render([captured], theme="dark", scan_colors=colors, scan_x=0.8)
                    self.assertEqual(result["spans"], original["spans"])
                    self.assertEqual((result["width"], result["height"]), (original["width"], original["height"]))
                    self.assertNotIn("Unsent draft", str(captured))
                    self.assertNotIn("Reply avatar", str(captured))
                    self.assertIn("View quotes", str(captured["render"]["root"]))
                    self.assertEqual(self.page.locator("#card").bounding_box()["height"], source_height)
                    if layout == "collapsed":
                        self.assertNotIn("发布你的回复", str(captured))
                    elif layout != "avatar-only":
                        self.assertEqual(self.page.locator("#composer textarea").input_value(), "Unsent draft")
                finally:
                    self.page.locator(".details").evaluate("""post => {
                      post.querySelector("#composer").remove();
                      post.querySelector("#separator")?.remove();
                      post.querySelector("#reply-user")?.remove();
                      post.querySelector("form[hidden]")?.remove();
                    }""")


if __name__ == "__main__":
    unittest.main(verbosity=2)
