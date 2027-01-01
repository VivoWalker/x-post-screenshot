"""Run with Python Playwright and an installed Chromium (CHROMIUM may specify its path)."""
import base64
import json
import os
from pathlib import Path
import shutil
import unittest

from playwright.sync_api import expect, sync_playwright

from mp4_fixture import check_recording

ROOT = Path(__file__).resolve().parents[1]
PAGE = """<meta charset="utf-8"><style>article{width:300px;min-height:140px}
body{min-height:2000px}img{width:30px;height:30px}</style>
<main data-testid="primaryColumn"><article id="parent"><a href="/a/status/1"><time>1</time></a></article>
<article id="reply"><div data-testid="quoteTweet"><a href="/q/status/55"><time>quote</time></a></div>
<a href="/b/status/2"><time>2</time></a><a href="/b/status/2/photo/1">photo</a></article></main>"""

REDESIGNED_PAGE = """<meta charset="utf-8"><style>
main {width: 420px; margin: 16px auto}
.px-horizontal {padding-inline: 24px}
.py-vertical {padding-block: 16px}
main article {min-height: 90px}
li {list-style: none}
ul {margin: 0; padding: 0}
aside {position: absolute; width: 140px; right: 0; top: 0}
[data-slot="embedded-tweet-frame"] {padding: 10px; border: 1px solid gray}
</style>
<aside><article id="sidebar"><a href="/other/status/99"><time>11:00</time></a></article></aside>
<main>
  <section>
    <div id="focused-card" class="px-horizontal py-vertical">
      <article id="focal">
        <div data-post-avatar="true">作者</div>
        <div dir="auto" class="whitespace-pre-wrap"><a href="/other/status/78">正文链接</a></div>
        <div role="link" data-href="/quoted/status/79" data-slot="embedded-tweet-frame">
          <a aria-hidden="true" href="/quoted/status/79"></a>
          <article id="embedded"><a href="/quoted/status/79">引用帖</a></article>
        </div>
        <a href="/author/status/21">12:00</a>
      </article>
    </div>
    <ul>
      <li><div id="reply-card" role="link" data-href="/reply/status/22" class="px-horizontal py-vertical">
        <a aria-hidden="true" href="/reply/status/22" tabindex="-1"></a>
        <article id="modern-reply">
          <div data-post-avatar="true">回复作者</div>
          <div dir="auto" class="whitespace-pre-wrap"><a href="/other/status/80">回复正文</a></div>
        </article>
      </div></li>
      <li><div id="next-card" role="link" data-href="/other/status/23" class="px-horizontal py-vertical">
        <a aria-hidden="true" href="/other/status/23" tabindex="-1"></a>
        <article id="modern-next"><div data-post-avatar="true">另一位作者</div>独立卡片</article>
      </div></li>
    </ul>
  </section>
</main>"""


class BrowserSmoke(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.pw = sync_playwright().start()
        cls.browser = cls.pw.chromium.launch(executable_path=os.getenv("CHROMIUM") or shutil.which("chromium"),
            args=["--autoplay-policy=no-user-gesture-required"])
        print("Chromium", cls.browser.version, flush=True)

    @classmethod
    def tearDownClass(cls):
        cls.browser.close()
        cls.pw.stop()

    def setUp(self):
        self.ctx = self.browser.new_context()
        self.addCleanup(self.ctx.close)
        self.page = self.ctx.new_page()
        self.page.route("https://x.com/**", lambda r: r.fulfill(content_type="text/html", body=PAGE))
        self.page.goto("https://x.com/b/status/2")
        self.page.evaluate("""() => {
          window.chrome = {runtime: {
            onMessage: {addListener(f) { window.respond = m => new Promise(r => f(m, {}, r)); }},
            sendMessage(m) {
              if (m.type === 'X_SHOT_SELECTION') {
                window.selection = m;
                return new Promise(r => { window.complete = r; });
              }
              return Promise.resolve({alive: true});
            }
          }};
          window.request = (type, extra = {}) => respond({type, jobId: selection.jobId, ...extra});
        }""")

    def stall_request(self, route):
        # Keep the request pending for the test, then release it before ctx.close.
        self.addCleanup(route.abort)

    def script(self, name):
        if name in ("content.js", "post-snapshot.js"):
            self.page.add_script_tag(path=str(ROOT / "dom-shared.js"))
        self.page.add_script_tag(path=str(ROOT / name))

    def test_mp4_setting_persists_in_the_shortcut_options(self):
        url = "https://x.com/extension-options/options.html"
        for file in ("options.html", "options.css", "options.js", "icons/icon-32.png", "icons/icon-128.png"):
            self.page.route(f"https://x.com/extension-options/{file}*",
                            lambda route, _request, asset=file: route.fulfill(path=ROOT / asset))
        self.page.add_init_script("""(() => {
          const firefox = location.search === "?firefox";
          const listeners = [];
          window.chrome = {
            runtime: { getManifest: () => ({permissions: firefox ? [] : ["tabCapture", "storage"]}) },
            commands: {
              getAll: async () => [{name: "start-capture", shortcut: "Alt+Shift+S"}],
              ...(firefox ? {openShortcutSettings: async () => { window.shortcutDestination = "firefox"; }} : {})
            },
            tabs: {create: async ({url}) => { window.shortcutDestination = url; }},
            ...(firefox ? {} : {storage: {
              onChanged: {addListener: (listener) => listeners.push(listener)},
              local: {
                get: async (key) => ({[key]: JSON.parse(localStorage.getItem(key))}),
                set: async (settings) => {
                  const [key, value] = Object.entries(settings)[0];
                  localStorage.setItem(key, JSON.stringify(value));
                  listeners.forEach(listener => listener({[key]: {newValue: value}}, "local"));
                }
              }
            }})
          };
        })()""")
        self.page.goto(url)
        background = self.page.get_by_role("checkbox", name="后台生成 PNG")
        expect(background).to_be_checked()
        layout = self.page.locator("#gallery-layout")
        expect(layout).to_have_value("smart")
        layout.select_option("original")
        self.page.reload()
        expect(layout).to_have_value("original")
        background.uncheck()
        toggle = self.page.get_by_role("checkbox", name="录制视频帖为 MP4")
        expect(toggle).to_be_enabled(timeout=2000)
        expect(toggle).not_to_be_checked()
        toggle.check()
        expect(toggle).to_be_enabled()
        self.page.reload()
        expect(toggle).to_be_checked()
        expect(background).not_to_be_checked()
        self.page.get_by_role("button", name="更改快捷键").click()
        self.assertEqual(self.page.evaluate("shortcutDestination"), "chrome://extensions/shortcuts")
        toggle.uncheck()
        expect(toggle).to_be_enabled()
        self.page.reload()
        expect(toggle).to_be_enabled()
        expect(toggle).not_to_be_checked()

        self.page.goto(url + "?firefox")
        expect(self.page.locator("#mp4-settings")).to_be_hidden()
        expect(self.page.locator("#background-png-settings")).to_be_hidden()
        self.page.get_by_role("button", name="更改快捷键").click()
        self.assertEqual(self.page.evaluate("shortcutDestination"), "firefox")

    def test_background_png_detaches_post_data_before_the_page_changes(self):
        self.page.evaluate("""() => {
          document.querySelector('#parent').insertAdjacentHTML('beforeend', '<p data-testid="tweetText">first</p>');
          document.querySelector('#reply').insertAdjacentHTML('beforeend', '<p data-testid="tweetText">chosen reply</p>');
        }""")
        self.script("post-snapshot.js")
        self.script("content.js")
        self.page.evaluate("respond({type:'X_SHOT_ENTER',backgroundPng:true})")
        expect(self.page.locator("#x-shot-toast")).to_contain_text("后台 PNG")
        self.page.locator("#reply").click()
        self.assertEqual(self.page.evaluate("selection.snapshot.posts.map(p => p.text)"), ["first", "chosen reply"])
        self.page.mouse.wheel(0, 450)
        self.page.wait_for_function("scrollY >= 450")
        result = self.page.evaluate("""async () => {
          document.querySelector('#reply').remove();
          history.pushState(null, '', '/home');
          window.scrollTo(0, 500);
          const capture = await request('X_SHOT_PREPARE', {selection:selection.selection});
          return {scroll:scrollY, selected:selection.snapshot.posts.at(-1).text,
            locked:document.documentElement.classList.contains("x-shot-capturing"), capture:capture.ok};
        }""")
        self.assertEqual(result, {"scroll": 500, "selected": "chosen reply", "locked": False, "capture": False})

    def test_pending_work_tab_can_recover_late_timeline_media_without_interrupting_browsing(self):
        self.page.evaluate("""() => {
          document.querySelector("main").innerHTML = '<article id="item"><a href="/b/status/2"><time>2</time></a>' +
              '<div data-testid="tweetText">body</div><a href="/b/status/2/photo/1"></a></article>' +
              '<button style="margin-top:500px" onclick="window.clicked=true">Continue browsing</button>';
        }""")
        self.script("post-snapshot.js")
        self.script("content.js")
        self.page.evaluate("respond({type:'X_SHOT_ENTER',backgroundPng:true})")
        self.page.locator("#item").click()
        self.assertTrue(self.page.evaluate("selection.snapshot.posts[0].needsLoad"))
        self.page.mouse.wheel(0, 400)
        self.page.wait_for_function("scrollY >= 350")
        self.page.get_by_text("Continue browsing").click()
        self.page.evaluate("""() => {
          item.querySelector("a:last-child").innerHTML = '<img loading="lazy" data-src="https://pbs.twimg.com/media/late">';
        }""")
        before = self.page.evaluate("[scrollY, document.activeElement.tagName, item.outerHTML]")
        result = self.page.evaluate("request('X_SHOT_READ_PHOTO_SOURCES',{postId:'2'})")
        self.assertEqual(result["images"][0]["src"], "https://pbs.twimg.com/media/late")
        self.assertTrue(self.page.evaluate("window.clicked"))
        self.assertEqual(before, self.page.evaluate("[scrollY, document.activeElement.tagName, item.outerHTML]"))
        self.page.evaluate("item.remove()")
        self.assertEqual(self.page.evaluate("request('X_SHOT_READ_PHOTO_SOURCES',{postId:'2'})")["images"], [])
        self.page.evaluate("complete({ok:true})")

    def test_background_transport_keeps_fallback_assets_only_when_needed(self):
        for needs_load in (False, True):
            with self.subTest(needs_load=needs_load):
                self.page.evaluate("""async pending => {
                  const canvas = document.createElement("canvas");
                  canvas.getContext("2d").fillRect(0, 0, 50, 50);
                  window.src = canvas.toDataURL();
                  document.querySelector("main").innerHTML = '<article><a href="/b/status/2"><time>2</time></a>' +
                    '<div data-testid="tweetText">visible text' +
                    (pending ? '<button data-testid="tweetTextShowMore">Show more</button>' : '') +
                    '</div><a href="/b/status/2/photo/1"><img src="' + src + '"></a></article>';
                  await document.querySelector("img").decode();
                }""", needs_load)
                if not needs_load:
                    self.script("post-snapshot.js")
                    self.script("content.js")
                self.page.evaluate("respond({type:'X_SHOT_ENTER',backgroundPng:true})")
                self.page.locator("article").click()
                result = self.page.evaluate("""async () => {
                  const post = selection.snapshot.posts[0];
                  complete({ok:true});
                  return [post.needsLoad, JSON.stringify(post.render).includes(src),
                          post.images.some(image => image.src === src)];
                }""")
                self.assertEqual(result, [needs_load, True, needs_load])

    def test_work_tab_promotes_lazy_media_but_timeline_snapshot_leaves_it_alone(self):
        self.page.evaluate("Object.defineProperty(document, 'hidden', {value:true, configurable:true})")
        self.script("post-snapshot.js")
        self.script("content.js")
        self.page.route("https://pbs.twimg.com/**", self.stall_request)
        self.page.evaluate("""() => {
          window.scrollTo(0, 420);
          reply.innerHTML = '<a href="/b/status/2"><time>today</time></a>' +
            '<a href="/b/status/2/photo/1"><img loading="lazy" width="30" height="30" src="https://pbs.twimg.com/media/lazy"></a>';
          xShotReadPost(reply);
        }""")
        image = self.page.locator("#reply img")
        self.assertEqual(image.get_attribute("loading"), "lazy")
        result = self.page.evaluate("respond({type:'X_SHOT_READ_WORK_POST',postId:'2'})")
        self.assertTrue(result["ok"], result)
        self.assertFalse(result["posts"][0]["needsLoad"])
        self.assertEqual(image.get_attribute("loading"), "eager")
        self.assertEqual(self.page.evaluate("scrollY"), 420)

    def test_work_tab_stops_when_user_activates_it_during_image_wait(self):
        self.script("post-snapshot.js")
        self.script("content.js")
        result = self.page.evaluate("""async () => {
          let reads = 0, release;
          Object.defineProperty(document, "hidden", {value:true, configurable:true});
          window.xShotWaitForCardImages = () => new Promise(done => release = done);
          window.xShotReadPost = () => { reads++; return {}; };
          const pending = respond({type:"X_SHOT_READ_WORK_POST",postId:"2"});
          Object.defineProperty(document, "hidden", {value:false, configurable:true});
          document.dispatchEvent(new Event("visibilitychange"));
          release();
          return [await pending, reads];
        }""")
        self.assertFalse(result[0]["ok"])
        self.assertIn("标签页", result[0]["error"])
        self.assertEqual(result[1], 0)

    def test_work_tab_reads_the_parent_chain_in_order(self):
        self.page.evaluate("Object.defineProperty(document, 'hidden', {value:true, configurable:true})")
        self.script("post-snapshot.js")
        self.script("content.js")
        result = self.page.evaluate("respond({type:'X_SHOT_READ_WORK_POST',postId:'2',includeParents:true})")
        self.assertTrue(result["ok"], result)
        self.assertEqual([post["id"] for post in result["posts"]], ["1", "2"])

    def test_work_tab_waits_for_thread_images_together(self):
        self.page.evaluate("Object.defineProperty(document, 'hidden', {value:true, configurable:true})")
        self.script("post-snapshot.js")
        self.script("content.js")
        self.page.evaluate("""() => {
          window.waiting = [];
          window.xShotWaitForCardImages = article =>
            new Promise(resolve => waiting.push([article.id, resolve]));
          window.readPosts = respond({type:'X_SHOT_READ_WORK_POST',postId:'2',includeParents:true});
        }""")
        self.assertEqual(self.page.evaluate("waiting.map(([id]) => id)"), ["parent", "reply"])
        result = self.page.evaluate("waiting.reverse().forEach(([,done]) => done()); readPosts")
        self.assertTrue(result["ok"], result)
        self.assertEqual([post["id"] for post in result["posts"]], ["1", "2"])

    def test_missing_background_component_never_starts_viewport_capture(self):
        self.script("content.js")
        self.page.evaluate("respond({type:'X_SHOT_ENTER',backgroundPng:true})")
        self.page.locator("#reply").click()
        expect(self.page.locator("#x-shot-toast")).to_contain_text("刷新 X 页面", timeout=1500)
        self.assertTrue(self.page.evaluate("typeof selection === 'undefined'"))
        self.assertFalse(self.page.evaluate("document.documentElement.classList.contains('x-shot-selecting')"))

    def test_cancel_stops_pending_page_download_and_rejects_old_job(self):
        self.script("post-snapshot.js")
        self.script("content.js")
        self.page.evaluate("""() => {
          window.downloads = [];
          HTMLAnchorElement.prototype.click = function () { downloads.push(this.download); };
        }""")
        for background in (True, False):
            with self.subTest(background=background):
                self.page.evaluate("""backgroundPng => respond({
                  type:'X_SHOT_ENTER', backgroundPng, outputAction:'download'
                })""", background)
                self.page.locator("#parent").click()
                self.page.evaluate("""() => {
                  window.fetch = () => new Promise(resolve => {
                    window.release = () => resolve(new Response(new Blob(["photo"], {type:"image/png"})));
                  });
                  window.delivery = request("X_SHOT_DOWNLOAD", {dataUrl:"data:image/png;base64,AQID"});
                }""")
                self.page.keyboard.press("Escape")
                result = self.page.evaluate("() => { release(); return delivery; }")
                self.page.evaluate("complete({ok:false, error:'截图已取消'})")
                self.assertFalse(result["ok"])
                self.assertEqual(self.page.evaluate("downloads"), [])
                expect(self.page.locator("#x-shot-toast")).to_have_text("已取消")
                stale = self.page.evaluate("""async () => {
                  window.fetch = async () => new Response("old");
                  return request("X_SHOT_DOWNLOAD", {dataUrl:"data:image/png;base64,AQID"});
                }""")
                self.assertFalse(stale["ok"])
                self.assertEqual(self.page.evaluate("downloads"), [])

    def test_escape_during_clipboard_write_never_starts_a_second_write(self):
        self.script("post-snapshot.js")
        self.script("content.js")
        self.page.evaluate("""() => {
          window.copies = 0;
          navigator.clipboard.write = () => {
            if (++copies > 1) return Promise.resolve();
            return new Promise((_, reject) => { window.deny = () => reject(Error("denied")); });
          };
        }""")
        self.page.evaluate("respond({type:'X_SHOT_ENTER',backgroundPng:true})")
        self.page.locator("#parent").click()
        self.page.evaluate("""() => {
          window.delivery = request("X_SHOT_BACKGROUND_PNG_PART", {data:"AQID",last:true});
        }""")
        self.page.keyboard.press("Escape")
        result = self.page.evaluate("() => { deny(); return delivery; }")
        self.assertEqual(self.page.evaluate("copies"), 1)
        self.assertFalse(result["ok"])
        expect(self.page.locator("#x-shot-toast")).to_have_text("已取消")

    def test_missing_clipboard_allows_explicit_png_save_without_auto_download(self):
        self.script("post-snapshot.js")
        self.script("content.js")
        self.page.evaluate("""() => {
          Object.defineProperty(navigator, "clipboard", {value:undefined});
          window.downloads = [];
          HTMLAnchorElement.prototype.click = function () {
            downloads.push({name:this.download, bytes:fetch(this.href).then(r => r.arrayBuffer())});
          };
        }""")
        self.page.evaluate("respond({type:'X_SHOT_ENTER',backgroundPng:true})")
        self.page.locator("#parent").click()
        self.assertTrue(self.page.evaluate("selection.copyInPage"))
        result = self.page.evaluate("""() => {
          const data = document.createElement("canvas").toDataURL().split(",")[1];
          return request("X_SHOT_BACKGROUND_PNG_PART", {data,last:true});
        }""")
        self.assertTrue(result["deferredCopy"])
        self.page.evaluate("complete({ok:true})")
        self.assertEqual(self.page.evaluate("downloads.length"), 0)
        self.page.get_by_role("button", name="下载 PNG").click(timeout=2000)
        self.assertEqual(self.page.evaluate("downloads.length"), 1)
        self.assertTrue(self.page.evaluate("downloads[0].name.endsWith('.png')"))
        self.assertEqual(self.page.evaluate("async () => [...new Uint8Array(await downloads[0].bytes,0,8)]"),
                         [137, 80, 78, 71, 13, 10, 26, 10])

    def test_clipboard_sync_denial_does_not_block_background_snapshot(self):
        self.script("post-snapshot.js")
        self.script("content.js")
        self.page.evaluate("""() => {
          navigator.clipboard.write = () => { throw new DOMException("denied","NotAllowedError"); };
        }""")
        self.page.evaluate("respond({type:'X_SHOT_ENTER',backgroundPng:true,outputAction:'both'})")
        self.page.locator("#parent").click()
        self.assertTrue(self.page.evaluate("!!window.selection?.snapshot"))
        result = self.page.evaluate("request('X_SHOT_BACKGROUND_PNG_PART',{data:'AQID', last:true})")
        self.assertTrue(result["deferredCopy"])
        self.page.get_by_role("button", name="点此复制").click()
        expect(self.page.locator("#x-shot-toast")).to_contain_text("下载 PNG")
        self.page.evaluate("""respond({type:"X_SHOT_NOTICE",kind:"info",text:"已发起下载",
                                      deferredJobId:selection.jobId})""")
        expect(self.page.locator("#x-shot-toast")).to_contain_text("下载 PNG")

    def test_original_clipboard_denial_can_recover_after_restore(self):
        self.page.evaluate("""() => {
          navigator.clipboard.write = async () => { throw Error("denied"); };
        }""")
        self.select()
        result = self.page.evaluate("""() => request('X_SHOT_COPY',{
          dataUrl:document.createElement('canvas').toDataURL()
        })""")
        self.assertTrue(result["ok"])
        self.assertTrue(result["deferredCopy"])
        self.page.evaluate("request('X_SHOT_RESTORE')")
        self.page.evaluate("complete({ok:true})")
        self.page.evaluate("navigator.clipboard.write = async () => {}")
        self.page.get_by_role("button", name="点此复制").click(timeout=2000)
        expect(self.page.locator("#x-shot-toast")).to_have_text("已复制到剪贴板")

    def test_background_multiselect_of_one_skips_page_image_reads(self):
        self.script("post-snapshot.js")
        self.script("content.js")
        self.page.evaluate("""() => {
          window.readCount = 0;
          window.xShotPreparePageImages = () => { readCount++; return null; };
        }""")
        self.page.evaluate("respond({type:'X_SHOT_ENTER',backgroundPng:true,outputAction:'download'})")
        self.page.keyboard.press("Shift")
        self.page.locator("#parent").click()
        self.page.keyboard.press("Enter")
        self.page.wait_for_function("window.selection?.selection.multi")
        self.assertEqual(self.page.evaluate("selection.selection.ids"), ["1"])
        self.assertEqual(self.page.evaluate("readCount"), 0)

    def test_stalled_optional_image_does_not_delay_capture_or_discard_ready_images(self):
        self.page.route("https://pbs.twimg.com/media/**", lambda route: route.fulfill(
            content_type="image/svg+xml", headers={"Access-Control-Allow-Origin": "*"},
            body='<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16"/>'))
        self.script("post-snapshot.js")
        self.script("content.js")
        self.page.evaluate("""async () => {
          document.getElementById("parent").insertAdjacentHTML("beforeend",
            '<img crossorigin="anonymous" src="https://pbs.twimg.com/media/ready">' +
            '<img src="https://pbs.twimg.com/media/slow">');
          await Promise.all([...document.images].map(img => img.decode()));
          window.fetch = (src, {signal}) => new Promise((_, reject) => {
            window.readURL = src;
            const start = performance.now();
            signal.addEventListener("abort", () => {
              window.readMs = performance.now() - start;
              reject(signal.reason);
            });
          });
        }""")
        self.page.evaluate("respond({type:'X_SHOT_ENTER',backgroundPng:true,outputAction:'download'})")
        self.page.locator("#parent").click()
        self.page.wait_for_function("window.selection")
        self.assertEqual(self.page.evaluate("readURL"), "https://pbs.twimg.com/media/slow")
        self.assertLess(self.page.evaluate("readMs"), 1200)
        self.assertEqual(self.page.evaluate("Object.keys(selection.snapshot.pageImages)"),
                         ["https://pbs.twimg.com/media/ready"])
        self.assertIn("https://pbs.twimg.com/media/slow", str(self.page.evaluate("selection.snapshot.posts")))
        self.page.evaluate("complete({ok:true})")

    def test_background_queue_waits_for_page_images_and_respects_escape(self):
        self.script("post-snapshot.js")
        self.script("content.js")
        self.page.evaluate("""() => {
          window.sent = [];
          chrome.runtime.sendMessage = async message => {
            if (message.type === "X_SHOT_SELECTION") sent.push(message.selection.selectedId);
            return {ok:true};
          };
          window.xShotPreparePageImages = () => {
            const controller = new AbortController();
            const ready = new Promise(resolve => {
              window.finishImages = () => resolve({images:{}, direct:0});
              controller.signal.addEventListener("abort", finishImages);
            });
            window.readSignal = controller.signal;
            return {take: () => ready, controller};
          };
        }""")
        for cancel in (True, False):
            with self.subTest(cancel=cancel):
                for target in ("#parent", "#reply"):
                    self.page.evaluate("respond({type:'X_SHOT_ENTER',backgroundPng:true,outputAction:'download'})")
                    self.page.locator(target).click()
                self.assertEqual(self.page.evaluate("sent"), [])
                if cancel:
                    self.page.keyboard.press("Escape")
                    self.assertTrue(self.page.evaluate("readSignal.aborted"))
                    self.assertEqual(self.page.evaluate("sent"), [])
                else:
                    self.page.evaluate("finishImages()")
                    self.assertEqual(self.page.evaluate("sent"), ["1", "2"])

    def test_background_copy_notice_keeps_next_selection_interactive(self):
        self.page.evaluate("""() => {
          window.allowCopy = false;
          navigator.clipboard.write = async () => {
            if (!allowCopy) throw new Error('Focus lost');
          };
        }""")
        self.script("post-snapshot.js")
        self.script("content.js")
        self.page.evaluate("respond({type:'X_SHOT_ENTER',backgroundPng:true})")
        self.page.locator("#reply").click()
        self.page.evaluate("respond({type:'X_SHOT_ENTER',backgroundPng:true})")
        result = self.page.evaluate("""request('X_SHOT_BACKGROUND_PNG_PART', {data:'AQID',last:true})""")
        self.assertTrue(result["deferredCopy"])
        hud = self.page.locator("#x-shot-toast[data-kind=selection]")
        expect(hud).to_contain_text("点此复制")
        self.page.keyboard.press("d")
        expect(hud).to_contain_text("复制+下载")
        self.page.evaluate("window.allowCopy = true")
        hud.get_by_role("button", name="点此复制").click()
        expect(hud).to_contain_text("已复制到剪贴板")
        hud.get_by_role("button", name="隐藏互动").click()
        self.page.locator("#parent").click()
        self.assertTrue(self.page.evaluate("selection.selection.hideMetrics"))
        self.assertEqual(self.page.evaluate("selection.selection.outputAction"), "both")

    def test_background_png_can_finish_copy_after_a_tab_switch(self):
        self.ctx.grant_permissions(["clipboard-read", "clipboard-write"], origin="https://x.com")
        self.script("post-snapshot.js")
        self.script("content.js")
        self.page.evaluate("respond({type:'X_SHOT_ENTER',backgroundPng:true})")
        self.page.locator("#reply").click()
        self.assertTrue(self.page.evaluate("selection.copyInPage === true"))

        other = self.ctx.new_page()
        cdp = self.ctx.new_cdp_session(self.page)
        cdp.send("Emulation.setFocusEmulationEnabled", {"enabled": False})
        other.bring_to_front()
        result = self.page.evaluate("""async () => {
          const canvas = document.createElement("canvas");
          canvas.width = 23;
          canvas.height = 11;
          canvas.getContext("2d").fillRect(0, 0, 23, 11);
          const data = canvas.toDataURL().split(",")[1];
          await request("X_SHOT_BACKGROUND_PNG_PART", {data:data.slice(0, 16), last:false});
          const copied = await request("X_SHOT_BACKGROUND_PNG_PART", {data:data.slice(16), last:true});
          return {copied, focused:document.hasFocus()};
        }""")
        self.assertEqual(result, {"copied": {"ok": True}, "focused": False})
        self.page.bring_to_front()
        dimensions = self.page.evaluate("""async () => {
          const items = await navigator.clipboard.read();
          const png = await items.find(item => item.types.includes("image/png")).getType("image/png");
          const bitmap = await createImageBitmap(png);
          return [bitmap.width, bitmap.height];
        }""")
        self.assertEqual(dimensions, [23, 11])

    def test_enabled_mp4_keeps_viewport_path_for_an_unmounted_video(self):
        self.page.evaluate("""() => document.querySelector('#reply').insertAdjacentHTML(
          'beforeend', '<div data-slot="post-video"><a href="/b/status/2/video/2">Video poster</a></div>')""")
        self.script("post-snapshot.js")
        self.script("content.js")
        self.page.evaluate("respond({type:'X_SHOT_ENTER',backgroundPng:true,recordMp4:true})")
        self.page.locator("#reply").click()
        self.assertFalse(self.page.evaluate("'snapshot' in selection"))

    def select(self):
        self.script("content.js")
        self.page.evaluate("respond({type:'X_SHOT_ENTER'})")
        self.page.locator("#reply").hover()
        self.page.locator("#reply").click()
        self.assertEqual(self.page.evaluate("selection.selection.ids"), ["1", "2"])

    def select_redesigned_layout(self, pathname="/author/status/21"):
        self.page.set_content(REDESIGNED_PAGE)
        self.page.evaluate("pathname => history.replaceState(null, '', pathname)", pathname)
        self.page.add_style_tag(path=str(ROOT / "content.css"))
        self.script("content.js")
        self.page.evaluate("respond({type:'X_SHOT_ENTER'})")

    def test_redesigned_timeline_padding_selects_the_complete_card(self):
        self.select_redesigned_layout("/home")
        # The clickable wrapper owns padding and interactions outside the article's box.
        card = self.page.locator("#reply-card")
        card.hover(position={"x": 8, "y": 8})
        mark = self.page.locator(".x-shot-hover-box")
        mark.wait_for(state="visible", timeout=1500)
        self.assertEqual(mark.bounding_box(), card.bounding_box())
        card.click(position={"x": 8, "y": 8})
        self.assertEqual(self.page.evaluate("selection.selection.ids"), ["22"])
        # X can replace the selected DOM node between the click and capture preparation.
        card.evaluate("(card) => card.replaceWith(card.cloneNode(true))")
        result = self.page.evaluate("request('X_SHOT_PREPARE',{selection:selection.selection,stillOnly:true})")
        self.assertTrue(result["ok"], result)
        bounds = card.bounding_box()
        self.assertEqual([result["capture"][axis] for axis in ("left", "top", "width", "height")],
                         [bounds[axis] for axis in ("x", "y", "width", "height")])

    def test_nested_timeline_card_uses_the_post_wrapper_in_both_capture_modes(self):
        self.select_redesigned_layout("/home")
        self.script("post-snapshot.js")
        self.page.locator("#reply-card").evaluate("""link => {
          const article = link.querySelector("article");
          const card = document.createElement("div");
          card.id = "padded-post";
          card.className = "px-horizontal py-vertical";
          link.before(card);
          link.classList.remove("px-horizontal", "py-vertical");
          card.append(link);
          const mount = document.createElement("div");
          link.append(mount);
          mount.append(article);
          article.insertAdjacentHTML("beforeend",
            '<div data-slot="embedded-tweet-frame"><article>引用帖</article></div>');
          card.append(document.createElement("span"));
        }""")
        card = self.page.locator("#padded-post")
        article = self.page.locator("#modern-reply")
        self.assertLess(article.bounding_box()["width"], card.bounding_box()["width"])
        article.hover()
        mark = self.page.locator(".x-shot-hover-box")
        expect(mark).to_be_visible()

        with self.subTest(mode="background"):
            post = article.evaluate("article => xShotReadPost(article)")
            self.assertEqual(post["id"], "22")
            self.assertEqual(post["render"]["width"], card.bounding_box()["width"])
            self.assertNotIn("独立卡片", json.dumps(post["render"]["root"], ensure_ascii=False))

        with self.subTest(mode="original"):
            self.assertEqual(mark.bounding_box(), card.bounding_box())
            card.click(position={"x": 5, "y": 5})
            self.assertEqual(self.page.evaluate("selection.selection.ids"), ["22"])
            prepared = self.page.evaluate("request('X_SHOT_PREPARE',{selection:selection.selection,stillOnly:true})")
            self.assertTrue(prepared["ok"], prepared)
            bounds = card.bounding_box()
            self.assertEqual([prepared["capture"][axis] for axis in ("left", "top", "width", "height")],
                             [bounds[axis] for axis in ("x", "y", "width", "height")])
            self.assertEqual(self.page.locator(".x-shot-selection-box").count(), 0)

    def test_redesigned_quote_hover_resolves_to_owning_post(self):
        self.select_redesigned_layout()
        self.page.locator("#embedded").hover()
        mark = self.page.locator(".x-shot-hover-box")
        mark.wait_for(state="visible", timeout=1500)
        self.assertEqual(mark.bounding_box(), self.page.locator("#focused-card").bounding_box())
        self.page.locator("#embedded").click()
        self.assertEqual(self.page.evaluate("selection.selection.ids"), ["21"])

    def test_redesigned_reply_keeps_focal_post_and_excludes_sidebar(self):
        self.select_redesigned_layout()
        self.page.locator("#modern-reply").click()
        self.assertEqual(self.page.evaluate("selection.selection.ids"), ["21", "22"])
        result = self.page.evaluate("request('X_SHOT_PREPARE',{selection:selection.selection,stillOnly:true})")
        self.assertTrue(result["ok"], result)
        first = self.page.locator("#focused-card").bounding_box()
        last = self.page.locator("#reply-card").bounding_box()
        self.assertEqual(result["capture"]["top"], first["y"])
        self.assertEqual(result["capture"]["height"], last["y"] + last["height"] - first["y"])

    def test_detail_selection_and_conversation_capture_exclude_composer(self):
        self.select_redesigned_layout()
        self.page.locator("#focal").evaluate("""post => {
          post.insertAdjacentHTML("beforeend",
            '<div id="actions" role="group"><button data-testid="reply">2</button></div>');
          post.insertAdjacentHTML("afterend",
            '<div id="composer"><div class="-mx-horizontal"><div class="border-divider border-t"> </div></div>' +
            '<div><form><textarea>unsent draft</textarea><button type="button">Reply</button></form></div></div>' +
            '<form id="second"><div role="textbox" contenteditable="plaintext-only">second draft</div></form>');
        }""")
        self.page.locator("#actions").hover(position={"x": 4, "y": 4})
        mark = self.page.locator(".x-shot-hover-box")
        mark.wait_for(state="visible", timeout=1500)
        selection_box = mark.bounding_box()
        composer = self.page.locator("#composer")
        self.assertEqual(selection_box["y"] + selection_box["height"], composer.bounding_box()["y"])
        composer.locator("textarea").hover()
        mark.wait_for(state="hidden", timeout=1500)

        self.page.locator("#modern-reply").click()
        self.assertEqual(self.page.evaluate("selection.selection.ids"), ["21", "22"])
        result = self.page.evaluate("request('X_SHOT_PREPARE',{selection:selection.selection,stillOnly:true})")
        self.assertTrue(result["ok"], result)
        self.assertFalse(composer.is_visible())
        self.assertFalse(self.page.locator("#second").is_visible())
        self.assertTrue(self.page.locator("#actions").is_visible())
        reply = self.page.locator("#reply-card").bounding_box()
        self.assertEqual(result["capture"]["top"] + result["capture"]["height"], reply["y"] + reply["height"])
        self.page.evaluate("complete({ok:true})")
        composer.wait_for(state="visible", timeout=1500)
        self.assertEqual(composer.locator("textarea").input_value(), "unsent draft")
        expect(self.page.locator("#second")).to_be_visible()
        expect(self.page.locator("#second")).to_have_text("second draft")

    def test_redesigned_multiselect_tracks_replaced_cards_by_permalink(self):
        self.select_redesigned_layout("/home")
        self.page.keyboard.press("Shift")
        self.page.locator("#modern-next").click()
        self.page.locator("#modern-reply").click()
        self.page.locator("#next-card").evaluate("(card) => card.replaceWith(card.cloneNode(true))")
        self.page.keyboard.press("Enter")
        self.assertEqual(self.page.evaluate("window.selection?.selection.ids"), ["22", "23"])
        result = self.page.evaluate("request('X_SHOT_PREPARE',{selection:selection.selection,stillOnly:true})")
        self.assertTrue(result["ok"], result)
        self.assertEqual([region["width"] for region in result["capture"]["regions"]], [420, 420])

    def test_generated_post_identity_survives_quote_and_dom_replacement(self):
        self.select_redesigned_layout("/home")
        prefixes = ["/author/status/", "https://x.com/author/status/", "https://twitter.com/i/web/status/"]
        for batch, prefix in enumerate(prefixes):
            with self.subTest(prefix=prefix):
                ids = [str(1900000000000000000 + batch * 10 + index) for index in range(4)]
                self.page.evaluate("""({ids, prefix}) => {
                  const href = id => prefix + id + '?s=20';
                  document.querySelector('#duplicate-card')?.remove();
                  const focused = document.querySelector('#focused-card');
                  const quote = focused.querySelector('[data-slot="embedded-tweet-frame"]');
                  quote.dataset.href = href(ids[3]);
                  for (const link of quote.querySelectorAll('a')) link.href = href(ids[3]);
                  focused.querySelector('#focal > a').href = href(ids[0]);
                  focused.querySelector('.whitespace-pre-wrap a').href = href(ids[2]);
                  const reply = document.querySelector('#reply-card');
                  reply.dataset.href = href(ids[1]);
                  reply.querySelector('a[aria-hidden]').href = href(ids[1]);
                  const duplicate = reply.cloneNode(true);
                  duplicate.id = 'duplicate-card';
                  duplicate.querySelector('article').removeAttribute('id');
                  reply.after(duplicate);
                  document.querySelector('#next-card').dataset.href = href(ids[2]);
                }""", {"ids": ids, "prefix": prefix})
                self.page.keyboard.press("Shift")
                self.page.locator("#modern-next").click()
                self.page.locator("#modern-reply").click()
                self.page.locator("#duplicate-card").click(position={"x": 8, "y": 8})
                self.assertEqual(self.page.locator(".x-shot-picked-box").count(), 1)
                self.page.locator("#embedded").click()
                self.page.locator("#modern-reply").click()
                self.page.locator("#next-card").evaluate("card => card.replaceWith(card.cloneNode(true))")
                self.page.keyboard.press("Enter")
                self.assertEqual(self.page.evaluate("selection.selection.ids"), ids[:3])
                prepared = self.page.evaluate("request('X_SHOT_PREPARE', {selection:selection.selection})")
                self.assertTrue(prepared["ok"], prepared)
                regions = prepared["capture"]["regions"]
                boxes = [self.page.locator(selector).bounding_box() for selector in
                         ("#focused-card", "#reply-card", "#next-card")]
                self.assertEqual(
                    [[region[axis] for axis in ("left", "top", "width", "height")] for region in regions],
                    [[box["x"], box["y"], box["width"], box["height"]] for box in boxes])
                position = self.page.evaluate("request('X_SHOT_SCROLL', {y:0})")
                self.page.locator("#next-card").evaluate("(card, id) => { card.dataset.href = '/other/status/' + id; }", ids[3])
                result = self.page.evaluate("position => request('X_SHOT_VERIFY', {position})", position)
                self.assertFalse(result["ok"], result)
                self.page.evaluate("request('X_SHOT_RESTORE')")
                self.page.evaluate("complete({ok:true})")
                if batch + 1 < len(prefixes):
                    self.page.evaluate("respond({type:'X_SHOT_ENTER'})")

    def test_multiselect_capture_hides_card_focus_outline_only_during_capture(self):
        self.select_redesigned_layout("/home")
        card = self.page.locator("#next-card")
        card.evaluate("""card => {
          card.tabIndex = 0;
          const article = card.querySelector("article");
          const mount = document.createElement("div");
          card.append(mount);
          mount.append(article);
        }""")
        self.page.add_style_tag(content="""
            #next-card { background: #101820; border: 1px solid #536471; }
            #next-card:focus-visible { outline: 2px solid white; outline-offset: -2px; }
        """)
        self.page.keyboard.press("Shift")
        self.page.locator("#modern-reply").click()
        self.page.locator("#modern-next").click()
        self.page.keyboard.press("Enter")
        self.assertEqual(self.page.evaluate("selection.selection.ids"), ["22", "23"])
        self.assertTrue(card.evaluate("(card) => card.matches(':focus-visible')"))
        self.assertEqual(card.evaluate("(card) => getComputedStyle(card).outlineWidth"), "2px")

        prepared = self.page.evaluate("request('X_SHOT_PREPARE',{selection:selection.selection,stillOnly:true})")
        self.assertTrue(prepared["ok"], prepared)
        self.assertTrue(card.evaluate("(card) => document.activeElement === card"))
        region = prepared["capture"]["regions"][1]
        frame = self.page.screenshot(clip={
            "x": region["left"], "y": region["top"], "width": region["width"], "height": region["height"]
        })
        colors = self.page.evaluate("""async url => {
          const image = await createImageBitmap(await (await fetch(url)).blob());
          const canvas = document.createElement("canvas");
          canvas.width = image.width;
          canvas.height = image.height;
          const context = canvas.getContext("2d");
          context.drawImage(image, 0, 0);
          const x = Math.floor(image.width / 2);
          return [0, 1].map(y => [...context.getImageData(x, y, 1, 1).data].slice(0, 3));
        }""", "data:image/png;base64," + base64.b64encode(frame).decode())
        self.page.evaluate("request('X_SHOT_RESTORE')")
        self.assertTrue(card.evaluate("(card) => card.matches(':focus-visible')"))
        self.assertEqual(card.evaluate("(card) => getComputedStyle(card).outlineWidth"), "2px")
        self.assertEqual(colors, [[83, 100, 113], [16, 24, 32]])

    def test_multiselect_uses_one_pick_when_a_permalink_appears(self):
        self.page.add_style_tag(path=str(ROOT / "content.css"))
        self.script("content.js")
        self.page.evaluate("""() => {
          for (const card of document.querySelectorAll("main article")) {
            card.setAttribute("data-testid", "tweet");
            card.textContent = "Post with permalink still loading";
          }
          window.loadPermalink = card => card.insertAdjacentHTML(
            "beforeend", '<a href="/fixture/status/7"><time>Today</time></a>');
        }""")
        self.page.evaluate("respond({type:'X_SHOT_ENTER'})")
        self.page.keyboard.press("Shift")
        reply_card = self.page.locator("#reply")
        picks = self.page.locator(".x-shot-picked-box")

        reply_card.click(position={"x": 20, "y": 35})
        self.assertEqual(picks.count(), 1)
        reply_card.evaluate("card => loadPermalink(card)")
        reply_card.click(position={"x": 20, "y": 35})
        self.assertEqual(picks.count(), 0)
        self.page.keyboard.press("Enter")
        self.assertTrue(self.page.evaluate("typeof selection === 'undefined'"))

        reply_card.click(position={"x": 20, "y": 35})
        other_copy = self.page.locator("#parent")
        other_copy.click(position={"x": 20, "y": 35})
        self.assertEqual(picks.count(), 2)
        other_copy.evaluate("card => loadPermalink(card)")
        self.page.keyboard.press("Enter")
        self.assertEqual(self.page.evaluate("selection.selection.ids"), ["7"])
        self.page.evaluate("complete({ok:true})")

    def test_redesigned_capture_rejects_a_dom_node_reused_for_another_post(self):
        self.select_redesigned_layout("/home")
        self.page.locator("#modern-reply").click()
        prepared = self.page.evaluate("request('X_SHOT_PREPARE',{selection:selection.selection,stillOnly:true})")
        self.assertTrue(prepared["ok"], prepared)
        position = self.page.evaluate("request('X_SHOT_SCROLL',{y:0})")
        self.page.locator("#reply-card").evaluate("card => card.dataset.href='/different/status/24'")
        response = self.page.evaluate("position => request('X_SHOT_VERIFY',{position})", position)
        self.assertFalse(response["ok"])

    def test_hover_across_cells_and_replaced_article(self):
        self.page.add_style_tag(path=str(ROOT / "content.css"))
        self.page.evaluate("""() => {
          const cell=document.createElement('div'); cell.dataset.testid='cellInnerDiv';
          cell.style.position='relative'; reply.before(cell); cell.append(reply);
          const hit=document.createElement('div'); hit.id='hit';
          hit.style='position:absolute;inset:0'; cell.append(hit);
        }""")
        self.script("content.js")
        self.page.evaluate("respond({type:'X_SHOT_ENTER'})")
        self.page.locator("#parent").hover()
        self.page.locator("#hit").hover(position={"x": 80, "y": 50})
        self.page.wait_for_function("""() => {
          const mark=document.querySelector('.x-shot-hover-box') || document.querySelector('.x-shot-hovered');
          return mark && !mark.hidden && mark.getBoundingClientRect().top === reply.getBoundingClientRect().top;
        }""", timeout=1200)
        self.page.evaluate("reply.replaceWith(reply.cloneNode(true)); reply.style.marginTop='8px'")
        self.page.wait_for_function("""() => document.querySelector('.x-shot-hover-box')?.getBoundingClientRect().top
          === reply.getBoundingClientRect().top""")
        self.page.keyboard.press("Escape")
        self.assertEqual(self.page.locator(".x-shot-selection-box").count(), 0)

    def test_multi_capture_only_picked_posts(self):
        self.page.set_viewport_size({"width": 800, "height": 420})
        self.page.add_style_tag(path=str(ROOT / "content.css"))
        self.page.evaluate("""() => {
          const first=document.querySelector('#parent');
          first.style='background:red;height:600px';
          reply.style='background:blue;height:300px';
          const last=document.createElement('article');
          last.id='last'; last.style='background:lime;width:200px;margin-left:30px';
          last.innerHTML='<a href="/c/status/3"><time>3</time></a><video width="10" height="10"></video>';
          reply.after(last);
        }""")
        for script in ["content.js", "capture-controller.js", "png-stitch.js"]:
            self.script(script)
        self.page.evaluate("respond({type:'X_SHOT_ENTER'})")
        self.page.keyboard.press("Shift")
        self.page.locator("#last").click()
        self.page.locator("#reply").click()
        self.page.locator("#reply").click()
        self.page.locator("#parent").click()
        self.page.evaluate("last.replaceWith(last.cloneNode(true))")
        self.page.keyboard.press("Enter")
        self.assertEqual(self.page.evaluate("selection.selection.ids"), ["1", "3"])
        self.assertEqual(self.page.locator(".x-shot-selection-box").count(), 0)
        self.page.evaluate("""() => { window.captureResult=(async () => {
          const initial=scrollY;
          chrome.tabs={query:async()=>[{id:1}],sendMessage:async()=>({ok:true}),
            captureVisibleTab:()=>new Promise(resolve=>{window.nextFrame=resolve;})};
          const job={tabId:1,windowId:1,controller:new AbortController(),step:f=>f(),
            page:async(type,fields)=>requireSuccess(await request(type,fields))};
          const prepared=await job.page('X_SHOT_PREPARE',{selection:selection.selection});
          const stitch=new XShotPngStitcher();
          stitch.begin(prepared.capture);
          await captureFrames(job,prepared.capture,(url,frame)=>stitch.addFrame(url,frame));
          const pixels=stitch.job.context;
          const rgb=(x,y)=>Array.from(pixels.getImageData(x,y,1,1).data).slice(0,3);
          const colors=[rgb(120,599),rgb(120,600),rgb(120,739),rgb(250,680)];
          const png=stitch.finish();
          await job.page('X_SHOT_RESTORE');
          return [prepared.hasVideo,png.width,png.height,colors,initial===scrollY];
        })().finally(()=>{window.finished=true;}); }""")
        while True:
            self.page.wait_for_function("window.finished || !!window.nextFrame", timeout=5000)
            if self.page.evaluate("Boolean(window.finished)"):
                break
            frame = "data:image/png;base64," + base64.b64encode(self.page.screenshot()).decode()
            self.page.evaluate("url => { nextFrame(url); window.nextFrame=null; }", frame)
        result = self.page.evaluate("captureResult")
        self.assertEqual(result, [False, 300, 740,
                         [[255, 0, 0], [0, 255, 0], [0, 255, 0], [255, 255, 255]], True])

    def test_empty_multiselect_and_cancel(self):
        self.page.add_style_tag(path=str(ROOT / "content.css"))
        self.script("content.js")
        self.page.evaluate("respond({type:'X_SHOT_ENTER'})")
        self.page.keyboard.press("Shift")
        self.page.locator("#reply").click()
        self.page.locator("#reply").click()
        self.page.keyboard.press("Enter")
        self.assertTrue(self.page.evaluate("document.documentElement.classList.contains('x-shot-selecting')"))
        self.page.keyboard.press("Escape")
        self.assertEqual(self.page.locator(".x-shot-selection-box, .x-shot-selecting").count(), 0)
        self.assertTrue(self.page.evaluate("window.selection === undefined"))

    def test_shift_switches_modes_and_clears_picks(self):
        self.select_redesigned_layout("/home")
        hint = self.page.locator("#x-shot-toast")
        picks = self.page.locator(".x-shot-picked-box")
        self.page.keyboard.press("Shift")
        self.page.locator("#modern-reply").click()
        self.page.locator("#modern-next").click()
        self.assertEqual(picks.count(), 2)
        self.assertTrue(hint.inner_text().startswith("多选模式"))
        self.assertIn("已选 2 条", hint.inner_text())
        self.assertTrue(self.page.evaluate("window.selection === undefined"))
        self.page.keyboard.press("Shift")
        self.assertTrue(hint.inner_text().startswith("单选模式"))
        self.assertEqual(picks.count(), 0)
        self.page.keyboard.press("Shift")
        self.page.keyboard.press("Enter")
        self.assertTrue(self.page.evaluate("window.selection === undefined"))
        self.page.keyboard.press("Shift")
        self.page.locator("#modern-next").click()
        selected = self.page.evaluate("selection.selection")
        self.assertEqual(selected["ids"], ["23"])
        self.assertFalse(selected.get("multi", False))

    def test_shift_tap_switches_once_and_ignores_shortcut_chords(self):
        self.select_redesigned_layout("/home")
        hint = self.page.locator("#x-shot-toast")
        single_hint = hint.inner_text()
        self.page.keyboard.press("Alt+Shift+S")
        self.assertEqual(hint.inner_text(), single_hint)
        self.page.keyboard.down("Shift")
        self.page.keyboard.down("Shift")
        self.assertEqual(hint.inner_text(), single_hint)
        self.page.keyboard.up("Shift")
        self.assertTrue(hint.inner_text().startswith("多选模式"))
        self.page.keyboard.press("Shift+ArrowDown")
        self.assertTrue(hint.inner_text().startswith("多选模式"))
        self.page.locator("#modern-reply").click(modifiers=["Shift"])
        self.assertIn("已选 1 条", hint.inner_text())
        self.page.keyboard.press("Enter")
        self.assertEqual(self.page.evaluate("selection.selection.ids"), ["22"])

    def test_wrapped_grid_replaces_entire_block_and_restores_tiles(self):
        self.page.add_style_tag(path=str(ROOT / "content.css"))
        self.page.evaluate("""async () => {
          const grid = document.getElementById('reply').appendChild(document.createElement('div'));
          grid.id = 'grid';
          grid.style = 'display:grid;grid-template-columns:repeat(3,1fr)';
          for (let i=1;i<=5;i++) {
            const a = grid.appendChild(document.createElement('div')).appendChild(document.createElement('a'));
            a.href = '/b/status/2/photo/'+i;
            const c = document.createElement('canvas');
            c.width = 30+i;
            const img = a.appendChild(new Image());
            img.src = c.toDataURL();
            await img.decode();
          }
        }""")
        self.script("post-snapshot.js")
        self.select()
        result = self.page.evaluate("request('X_SHOT_PREPARE',{selection:selection.selection,stillOnly:true})")
        self.assertTrue(result["ok"], result)
        self.assertEqual(self.page.locator("#grid.x-shot-original-media-hidden + .x-shot-media-gallery img").count(), 5)
        self.page.evaluate("request('X_SHOT_RESTORE')")
        self.assertEqual(self.page.locator("#grid img:visible").count(), 5)
        self.assertEqual(self.page.locator(".x-shot-media-gallery").count(), 0)

    def test_incomplete_carousel_does_not_replace_media(self):
        self.prepare_carousel()
        self.page.evaluate("""() => {
          window.xShotReadMountedCarousel = () => null;
          window.xShotScanCarouselTrack = async (_, collect) => {
            collect(1);
            return {reachedEnd:false, passedLimit:false};
          };
        }""")
        result = self.page.evaluate("request('X_SHOT_PREPARE',{selection:selection.selection,stillOnly:true})")
        self.assertFalse(result["ok"], result)
        self.assertIn("横向图库未加载完整", result["error"])
        self.assertEqual(self.page.locator(".x-shot-media-gallery, .x-shot-original-media-hidden").count(), 0)

    def prepare_carousel(self):
        self.page.add_style_tag(path=str(ROOT / "content.css"))
        self.page.evaluate("""() => {
          let scroller = document.createElement('div');
          scroller.id = 'carousel';
          scroller.setAttribute('role', 'group');
          scroller.style = 'width:100px;display:flex;overflow-x:auto';
          for(let i=0;i<3;i++){
            const a = document.createElement('a');
            a.style = 'min-width:100px'; a.href='/b/status/2/photo/'+(i+1);
            const img = document.createElement('img');
            const canvas = document.createElement("canvas");
            canvas.width = 30 + i;
            canvas.height = 20;
            const ctx = canvas.getContext("2d");
            ctx.fillStyle = ["red", "green", "blue"][i];
            ctx.fillRect(0, 0, canvas.width, canvas.height);
            img.src = canvas.toDataURL("image/png");
            a.append(img); scroller.append(a);
          }
          const group = document.createElement('div');
          group.innerHTML = '<div id="gallery-author" data-slot="post-author"><a href="/b">Detail author</a></div>';
          group.append(scroller);
          reply.append(group);
          scroller.scrollLeft=50;
          window.carouselScrollCalls = 0;
          const scrollTo = scroller.scrollTo.bind(scroller);
          scroller.scrollTo = (...args) => { carouselScrollCalls++; scrollTo(...args); };
        }""")
        self.page.locator("#carousel").evaluate("carousel => Promise.all([...carousel.querySelectorAll('img')].map(img => img.decode()))")
        self.script("post-snapshot.js")
        self.select()

    def test_conversation_gallery_and_restore(self):
        self.prepare_carousel()
        result = self.page.evaluate("request('X_SHOT_PREPARE',{selection:selection.selection,stillOnly:true})")
        self.assertTrue(result["ok"], result)
        self.assertEqual(self.page.locator(".x-shot-media-gallery img").count(), 3)
        self.assertEqual(self.page.evaluate("carouselScrollCalls"), 0)
        author = self.page.locator("#gallery-author")
        self.assertTrue(author.is_visible())
        self.assertLess(author.bounding_box()["y"], self.page.locator(".x-shot-media-gallery").bounding_box()["y"])
        self.page.evaluate("request('X_SHOT_SCROLL',{y:150})")
        self.page.keyboard.press("Escape")
        self.assertEqual(self.page.locator(".x-shot-media-gallery, .x-shot-capturing, .x-shot-target, .x-shot-original-media-hidden").count(), 0)
        self.assertEqual(self.page.evaluate("[scrollY,carousel.scrollLeft]"), [0, 50])
        self.assertFalse(self.page.evaluate("request('X_SHOT_SCROLL',{y:150})")["ok"])

    def test_first_viewport_decodes_images_mounted_during_preparation(self):
        self.select()
        outcome = self.page.evaluate("""async () => {
          const source = document.createElement("canvas").toDataURL();
          const decoded = [];
          function install(label, offscreen) {
            const image = new Image();
            image.src = source;
            if (offscreen) image.style.cssText = "position:absolute;top:1800px";
            image.decode = async () => {
              await new Promise(resolve => setTimeout(resolve, 25));
              decoded.push(label);
            };
            reply.append(image);
          }
          install("visible", false);
          install("below-fold", true);
          requestAnimationFrame(() => install("mounted on first paint", false));
          const prepared = await request("X_SHOT_PREPARE", {selection:selection.selection,stillOnly:true});
          return {ok:prepared.ok, decoded, scrollY};
        }""")
        self.assertTrue(outcome["ok"])
        self.assertEqual(outcome["scrollY"], 0)
        self.assertCountEqual(outcome["decoded"], ["visible", "mounted on first paint"])
        self.page.evaluate("complete({ok:true})")

    def test_initially_transparent_photo_can_finish_loading_before_first_capture(self):
        self.select()
        self.page.route("https://images.example/**", self.stall_request)
        outcome = self.page.evaluate("""async () => {
          const image = new Image();
          image.style.opacity = "0";
          image.onload = () => { image.style.opacity = "1"; };
          image.src = "https://images.example/placeholder";
          reply.append(image);
          setTimeout(() => { image.src = document.createElement("canvas").toDataURL(); }, 180);
          const prepared = await request("X_SHOT_PREPARE", {selection:selection.selection,stillOnly:true});
          return {ok:prepared.ok, width:image.naturalWidth, opacity:getComputedStyle(image).opacity};
        }""")
        self.assertEqual(outcome, {"ok": True, "width": 300, "opacity": "1"})
        self.page.evaluate("complete({ok:true})")

    def test_invisible_broken_placeholders_do_not_block_original_capture(self):
        self.select()
        self.page.evaluate("""() => {
          reply.insertAdjacentHTML("beforeend",
            '<div style="opacity:0"><img src="data:image/png;base64,AA=="></div>' +
            '<img style="visibility:hidden" src="data:image/png;base64,AA==">');
        }""")
        prepared = self.page.evaluate("request('X_SHOT_PREPARE',{selection:selection.selection,stillOnly:true})")
        self.assertTrue(prepared["ok"], prepared)
        result = self.page.evaluate("request('X_SHOT_SCROLL',{y:80})")
        self.assertTrue(result["ok"], result)
        self.page.evaluate("complete({ok:true})")

    def test_image_timeout_and_dom_replacement(self):
        self.select()
        self.page.route("https://images.example/**", self.stall_request)
        self.page.evaluate("""() => {
          const replacement = reply.cloneNode(true); reply.replaceWith(replacement);
          const img=document.createElement('img'); img.src='https://images.example/pending'; replacement.append(img);
        }""")
        result = self.page.evaluate("request('X_SHOT_PREPARE',{selection:selection.selection})")
        self.assertIn("未完整加载", result["error"])
        self.page.evaluate("request('X_SHOT_RESTORE')")
        self.assertFalse(self.page.evaluate("document.documentElement.classList.contains('x-shot-capturing')"))

    def test_missing_ancestor_cannot_silently_shorten_conversation(self):
        self.select()
        self.page.locator("#parent").evaluate("(e) => e.remove()")
        result = self.page.evaluate("request('X_SHOT_PREPARE',{selection:selection.selection})")
        self.assertFalse(result["ok"])

    def test_layout_shift_and_worker_disconnect(self):
        self.select()
        self.assertTrue(self.page.evaluate("request('X_SHOT_PREPARE',{selection:selection.selection})")["ok"])
        position = self.page.evaluate("request('X_SHOT_SCROLL',{y:128})")
        self.page.locator("#reply").evaluate("(e) => e.style.height='400px'")
        self.assertFalse(self.page.evaluate("(position) => request('X_SHOT_VERIFY',{position})", position)["ok"])
        self.page.evaluate("complete(undefined)")
        self.page.wait_for_function("!document.documentElement.classList.contains('x-shot-capturing')")
        self.assertEqual(self.page.evaluate("scrollY"), 0)

    def test_scroll_waits_for_a_photo_mounted_after_the_viewport_moves(self):
        self.page.set_viewport_size({"width": 800, "height": 420})
        self.page.add_style_tag(path=str(ROOT / "content.css"))
        self.select()
        self.page.evaluate("""() => {
          reply.style.cssText = "position:relative;height:880px";
          reply.insertAdjacentHTML("beforeend",
            '<div id="late-photo-slot" style="position:absolute;top:400px;width:100px;height:100px"></div>');
        }""")
        prepared = self.page.evaluate("request('X_SHOT_PREPARE',{selection:selection.selection,stillOnly:true})")
        self.assertTrue(prepared["ok"], prepared)
        result = self.page.evaluate("""async () => {
          window.addEventListener("scroll", () => {
            setTimeout(() => {
              const image = document.createElement("img");
              image.src = "data:image/svg+xml," + encodeURIComponent(
                '<svg xmlns="http://www.w3.org/2000/svg" width="100" height="100"><rect width="100" height="100" fill="green"/></svg>');
              document.getElementById("late-photo-slot").append(image);
            }, 105);
          }, {once:true});
          const position = await request("X_SHOT_SCROLL", {y:350});
          return {
            ok: position.ok, scrollY: position.scrollY,
            imageWidth: document.querySelector("#late-photo-slot img")?.naturalWidth || 0
          };
        }""")
        self.assertEqual(result, {"ok": True, "scrollY": 350, "imageWidth": 100})
        self.assertTrue(self.page.evaluate("request('X_SHOT_RESTORE')")["ok"])
        self.page.evaluate("complete({ok:true})")

    def test_generated_transient_overlays_are_hidden_and_restored(self):
        self.page.add_style_tag(path=str(ROOT / "content.css"))
        self.script("content.js")
        labels = ["Show 9 new posts", "查看新帖子", "新しいポスト", "Nouveaux posts", "Nuevas publicaciones"]
        self.page.evaluate("""labels => {
          const layer = document.body.appendChild(document.createElement('div'));
          layer.style.cssText = 'position:fixed;top:0;left:0;pointer-events:none';
          const templates = labels.flatMap(label => [
            ['button', {}, label],
            ['div', {role:'button', 'aria-label':label}, ''],
            ['button', {title:label}, '']
          ]);
          templates.push(
            ['div', {'data-testid':'toast'}, 'Site notification'],
            ['div', {id:'immersive-translate-popup'}, 'Translation toolbar'],
            ['div', {'data-testid':'UserHoverCard'}, 'Floating profile'],
            ['div', {role:'tooltip'}, 'Action tooltip']
          );
          const append = ([tag, attrs, text], parent) => {
            const node = document.createElement(tag);
            for (const [name, value] of Object.entries(attrs)) node.setAttribute(name, value);
            node.textContent = text;
            return parent.appendChild(node);
          };
          const author = append(['div', {'data-testid':'User-Name'}, 'Post author'], reply);
          const action = append(['button', {}, 'Show 9 replies'], reply);
          const preHidden = append(['div', {role:'tooltip', class:'x-shot-transient-hidden'}, 'Hidden'], document.body);
          const hidden = node => getComputedStyle(node).display === 'none';
          let active;
          let previous;
          window.mountOverlayCases = () => {
            previous = active;
            layer.replaceChildren();
            active = templates.map(template => append(template, layer));
          };
          window.overlayCases = () => ({
            overlays: active.map(hidden),
            author: hidden(author),
            action: hidden(action),
            preHidden: hidden(preHidden),
            formerClasses: previous ? previous.map(node => node.className) : []
          });
        }""", labels)
        overlay_count = len(labels) * 3 + 4
        for finish in ("restore", "cancel"):
            with self.subTest(finish=finish):
                self.page.evaluate("mountOverlayCases()")
                self.page.evaluate("respond({type:'X_SHOT_ENTER'})")
                self.page.locator("#reply").click()
                before = self.page.evaluate("overlayCases()")
                self.assertEqual(before["overlays"], [False] * overlay_count)
                prepared = self.page.evaluate("request('X_SHOT_PREPARE', {selection:selection.selection})")
                self.assertTrue(prepared["ok"], prepared)
                self.assertEqual(self.page.evaluate("overlayCases().overlays"), [True] * overlay_count)
                self.page.evaluate("addEventListener('scroll', mountOverlayCases, {once:true})")
                position = self.page.evaluate("request('X_SHOT_SCROLL', {y:150})")
                self.assertEqual(position["scrollY"], 150)
                during = self.page.evaluate("overlayCases()")
                self.assertEqual(during, {"overlays": [True] * overlay_count, "author": False,
                    "action": False, "preHidden": True, "formerClasses": ["x-shot-transient-hidden"] * overlay_count})
                if finish == "cancel":
                    self.page.keyboard.press("Escape")
                else:
                    self.assertTrue(self.page.evaluate("request('X_SHOT_RESTORE')")["ok"])
                self.page.evaluate("complete({ok:true})")
                restored = self.page.evaluate("overlayCases()")
                self.assertEqual(restored, {"overlays": [False] * overlay_count, "author": False,
                    "action": False, "preHidden": True, "formerClasses": [""] * overlay_count})
                self.assertEqual(self.page.evaluate("scrollY"), 0)

    def test_late_new_posts_pill_hides_the_whole_overlay_without_hiding_post_actions(self):
        self.page.add_style_tag(path=str(ROOT / "content.css"))
        self.page.evaluate("""() => {
          const column = document.querySelector("main");
          window.mountNewPostsPill = (label, avatarsOnly) => {
            document.getElementById("new-posts-pill")?.remove();
            const wrap = document.createElement("div");
            wrap.id = "new-posts-pill";
            wrap.style.cssText = "position:sticky;top:0;width:180px;height:30px;z-index:5;background:rgb(29,155,240);pointer-events:none";
            const status = wrap.appendChild(document.createElement("div"));
            // Keep the sampled pixel at x=5 clear of glyphs on every OS.
            status.style.paddingLeft = "12px";
            if (!avatarsOnly) status.setAttribute("role", "status");
            const link = status.appendChild(document.createElement("a"));
            link.href = "/home";
            if (label) link.setAttribute("aria-label", label);
            const pill = link.appendChild(document.createElement("span"));
            pill.dataset.testid = "pillLabel";
            pill.textContent = avatarsOnly ? "" : label;
            column.prepend(wrap);
          };
          const action = document.getElementById("reply").appendChild(document.createElement("button"));
          action.id = "post-action";
          action.textContent = "查看新帖子";
          mountNewPostsPill("New posts are available. See new posts.", false);
        }""")
        def pill_pixel():
            point = self.page.locator("#new-posts-pill").evaluate("""el => {
              const bounds = el.getBoundingClientRect();
              return [Math.floor(bounds.left)+5, Math.floor(bounds.top)+5];
            }""")
            png = base64.b64encode(self.page.screenshot()).decode()
            return self.page.evaluate("""async ({png, point}) => {
              const image = new Image();
              image.src = "data:image/png;base64," + png;
              await image.decode();
              const canvas = new OffscreenCanvas(image.naturalWidth, image.naturalHeight);
              const context = canvas.getContext("2d");
              context.drawImage(image, 0, 0);
              return [...context.getImageData(...point, 1, 1).data.slice(0, 3)];
            }""", {"png": png, "point": point})

        self.assertEqual(pill_pixel(), [29, 155, 240])
        self.select()
        self.assertTrue(self.page.evaluate("request('X_SHOT_PREPARE',{selection:selection.selection})")["ok"])
        self.assertEqual(self.page.locator("#new-posts-pill").evaluate("(el) => getComputedStyle(el).visibility"), "hidden")
        position = self.page.evaluate("request('X_SHOT_SCROLL',{y:150})")
        self.assertTrue(position["ok"])
        self.page.evaluate("mountNewPostsPill('', true)")
        self.page.wait_for_function("getComputedStyle(document.querySelector('#new-posts-pill')).visibility === 'hidden'", timeout=1500)
        self.assertEqual(self.page.locator("#new-posts-pill").evaluate("(el) => el.getBoundingClientRect().height"), 30)
        self.assertTrue(self.page.evaluate("(position) => request('X_SHOT_VERIFY', {position})", position)["ok"])
        self.assertNotEqual(pill_pixel(), [29, 155, 240])
        self.assertEqual(self.page.locator("#post-action").evaluate("(el) => getComputedStyle(el).display"), "inline-block")
        self.assertTrue(self.page.evaluate("request('X_SHOT_RESTORE')")["ok"])
        self.assertEqual(self.page.locator("#new-posts-pill").evaluate("(el) => getComputedStyle(el).visibility"), "visible")
        self.page.evaluate("complete({ok:true})")

    def test_fractional_png_pixel_rows(self):
        self.script("png-stitch.js")
        for scale in [1, 1.25, 1.5, 2]:
            with self.subTest(scale=scale):
                result = self.page.evaluate("""async scale => {
                  const stitch = new XShotPngStitcher(), width = 40, height = 80;
                  stitch.begin({top:0,left:0,width,height:120});
                  for(const scrollY of [0,40]){
                    const src = document.createElement('canvas'); src.width=width*scale; src.height=height*scale;
                    const ctx=src.getContext('2d');
                    for(let y=0;y<src.height;y++){
                      const row = y+scrollY*scale;
                      ctx.fillStyle='rgb('+row+','+(row%2 ? 255 : 0)+',0)';ctx.fillRect(0,y,src.width,1);
                    }
                    await stitch.addFrame(src.toDataURL(),{viewportWidth:width,viewportHeight:height,
                      scrollY,contentTop:scrollY ? 79.25 : 0,contentBottom:scrollY ? 120 : 79.25});
                  }
                  const {canvas,context}=stitch.job, bytes=context.getImageData(0,0,1,canvas.height).data;
                  const exact = [...bytes].every((v,i)=> i%4===0 ? v===i/4 : i%4!==1 || v===(Math.floor(i/4)%2 ? 255 : 0));
                  const result=stitch.finish();
                  return [exact,result.width,result.height,canvas.width];
                }""", scale)
                self.assertEqual(result, [True, 40*scale, 120*scale, 0])

    def test_sticky_timeline_notice_is_excluded_from_stitched_png(self):
        self.page.set_viewport_size({"width": 800, "height": 420})
        self.page.add_style_tag(path=str(ROOT / "content.css"))
        self.page.add_style_tag(content="""
          main { width: 300px }
          .sticky { position: sticky; top: 73px; z-index: 10 }
          .h-0 { height: 0 }
          .bg-btn-brand { background: rgb(29, 155, 240); width: 180px; height: 40px; border: 0 }
          .rounded-full { border-radius: 100px }
          #reply { position: relative; height: 960px; background: #111 }
          #valid-status { position: absolute; top: auto; bottom: 44px }
          #valid-status button { background: rgb(17, 211, 52) }
        """)
        self.script("png-stitch.js")
        self.page.evaluate("""() => {
          window.mountTimelineNotice = label => {
            document.getElementById("timeline-notice")?.remove();
            const status = document.createElement("div");
            status.id = "timeline-notice";
            status.className = "sticky h-0";
            status.setAttribute("role", "status");
            status.innerHTML = '<div><button class="bg-btn-brand rounded-full"></button></div>';
            status.querySelector("button").textContent = label;
            status.querySelector("button").setAttribute("aria-label", label);
            document.querySelector("main").prepend(status);
          };
          document.getElementById("reply").insertAdjacentHTML("beforeend",
            '<div role="status" id="valid-status" class="sticky h-0"><div>' +
            '<button class="bg-btn-brand rounded-full">Post action</button></div></div>');
          mountTimelineNotice("已发布");
          window.longPostStitcher = new XShotPngStitcher();
        }""")
        notice = self.page.locator("#timeline-notice button")
        self.assertTrue(notice.is_visible())
        self.select()
        prepared = self.page.evaluate("request('X_SHOT_PREPARE',{selection:selection.selection})")
        self.assertTrue(prepared["ok"], prepared)
        capture = prepared["capture"]
        self.page.evaluate("capture => longPostStitcher.begin(capture)", capture)
        next_row = capture["top"]
        bottom = next_row + capture["height"]
        segments = 0
        while next_row < bottom:
            position = self.page.evaluate("y => request('X_SHOT_SCROLL',{y})", max(0, next_row - 63))
            self.assertTrue(position["ok"], position)
            # Replicate a notice mounted after the page reports that it has settled.
            if segments:
                self.page.evaluate("mountTimelineNotice('')")
            screenshot = base64.b64encode(self.page.screenshot()).decode()
            end = min(bottom, position["scrollY"] + position["viewportHeight"])
            self.assertGreater(end, next_row)
            self.assertTrue(self.page.evaluate("(position) => request('X_SHOT_VERIFY',{position})", position)["ok"])
            self.page.evaluate("""({png, frame}) =>
                longPostStitcher.addFrame("data:image/png;base64," + png, frame)""",
                {"png": screenshot, "frame": {**position, "contentTop": next_row, "contentBottom": end}})
            next_row = end
            segments += 1

        result = self.page.evaluate("""async () => {
          const png = longPostStitcher.finish();
          const bitmap = await createImageBitmap(await (await fetch(png.dataUrl)).blob());
          const ctx = new OffscreenCanvas(bitmap.width, bitmap.height).getContext("2d");
          ctx.drawImage(bitmap, 0, 0);
          const {data} = ctx.getImageData(0, 0, bitmap.width, bitmap.height);
          let blue = 0, green = 0;
          for (let i = 0; i < data.length; i += 4) {
            if (data[i] === 29 && data[i+1] === 155 && data[i+2] === 240) blue++;
            if (data[i] === 17 && data[i+1] === 211 && data[i+2] === 52) green++;
          }
          return {blue, green, height: png.height};
        }""")
        self.assertGreaterEqual(segments, 3)
        self.assertEqual(result["height"], capture["height"])
        self.assertGreater(result["green"], 100)
        self.assertEqual(result["blue"], 0)
        self.assertTrue(self.page.evaluate("request('X_SHOT_RESTORE')")["ok"])
        self.assertTrue(notice.is_visible())
        self.page.evaluate("complete({ok:true})")

    def test_generated_media_ownership_and_footer_boundaries(self):
        self.script("content.js")
        cases = [(count, quote, quote_top) for count in (0, 1, 2, 4)
                 for quote in ("none", "marked", "foreign", "unknown") for quote_top in (200, 520)]
        outputs = self.page.evaluate("""async cases => {
          const results = [];
          const svg = 'data:image/svg+xml,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="30" height="30"/>');
          const addPhoto = (parent, href, top) => {
            const image = document.createElement('img');
            image.src = href ? svg : svg + '#pbs.twimg.com/media/unknown';
            image.style.cssText = 'position:absolute;left:36px;top:' + top + 'px';
            const container = href ? parent.appendChild(document.createElement('a')) : parent;
            if (href) container.href = href;
            container.append(image);
          };
          reply.style.cssText = 'position:relative;height:700px';
          for (const [count, quoteMode, quoteTop] of cases) {
            reply.innerHTML = '<a href="/b/status/2"><time>Own timestamp</time></a>' +
              '<video style="position:absolute;left:28px;top:160px;width:140px;height:120px"></video>';
            for (const top of [20, 620]) {
              const actions = document.createElement('div');
              actions.setAttribute('role', 'group');
              actions.style.cssText = 'position:absolute;top:' + top + 'px';
              actions.innerHTML = '<button data-testid="reply">Reply</button>';
              reply.append(actions);
            }
            for (let i = 0; i < count; i++) addPhoto(reply, '/b/status/2/photo/' + (i + 1), 300 + i * 20);
            if (quoteMode !== 'none') {
              const quote = document.createElement('section');
              quote.style.cssText = 'position:absolute;top:' + quoteTop + 'px';
              if (quoteMode === 'marked') quote.dataset.testid = 'quoteTweet';
              reply.append(quote);
              const href = {marked:'/b/status/2/photo/9', foreign:'/other/status/98/photo/1', unknown:null}[quoteMode];
              addPhoto(quote, href, 0);
            }
            const video = reply.querySelector('video');
            const rect = video.getBoundingClientRect();
            await respond({type:'X_SHOT_ENTER'});
            video.dispatchEvent(new MouseEvent('click', {bubbles:true, clientX:rect.left + 5, clientY:rect.top + 5}));
            const prepared = await request('X_SHOT_PREPARE', {selection:selection.selection, stillOnly:true});
            if (!prepared.ok) throw Error(prepared.error);
            const {capture} = prepared;
            const layout = await request('X_SHOT_VIDEO_POSITION', {capture});
            if (!layout.ok) throw Error(layout.error);
            const offset = reply.getBoundingClientRect().top + scrollY - capture.top;
            const {left, top, width, height} = layout.documentVideoRect;
            const reflow = layout.preservePostLayout ? null : {
              photos: layout.photoRects.map(photo => [photo.left, photo.top - offset, photo.width, photo.height]),
              footer: layout.footerTop - offset
            };
            results.push([layout.preservePostLayout, [left, top - offset, width, height], reflow]);
            await request('X_SHOT_RESTORE');
            complete({ok:true});
          }
          return results;
        }""", cases)
        for (count, quote, quote_top), actual in zip(cases, outputs):
            with self.subTest(count=count, quote=quote, quote_top=quote_top):
                reflow = None if quote != "none" else {
                    "photos": [[36, 300 + index * 20, 30, 30] for index in range(count)], "footer": 620
                }
                self.assertEqual(actual, [quote != "none", [28, 160, 140, 120], reflow])

    def test_generated_video_snapshot_is_reversible(self):
        self.script("content.js")
        states = [[bool(mask & (1 << flag)) for flag in range(5)] for mask in range(32)]
        failures = self.page.evaluate("""states => states.flatMap(([stillOnly, paused, muted, loop, connected], index) => {
          // A media double makes the restore contract independent of the codec installed on this machine.
          const time = index / 2;
          const volume = index / (states.length - 1);
          const video = { paused, muted, loop, currentTime:time, volume, isConnected:connected,
            pause() { this.paused = true; },
            play() { this.paused = false; return Promise.resolve(); }
          };
          const snapshot = xShotPrepareVideo(video, stillOnly);
          const preparedCorrectly = video.paused && video.muted === (stillOnly ? muted : true) &&
            video.volume === volume && video.currentTime === time;
          Object.assign(video, { muted:!muted, loop:!loop, currentTime:time + 40, volume:1 - volume });
          xShotRestoreVideo(snapshot);
          const restored = video.paused === (paused || !connected) && video.muted === muted &&
            video.loop === loop && video.currentTime === time && video.volume === volume;
          return preparedCorrectly && restored ? [] : [{index, preparedCorrectly, restored}];
        })""", states)
        self.assertEqual(failures, [])

    def test_media_restore(self):
        self.script("content.js")
        result = self.page.evaluate("""async () => {
          // Seekable, silent PCM tests an HTMLVideoElement without depending on MediaRecorder.
          const rate = 8000;
          const samples = rate * 2;
          const bytes = new Uint8Array(44 + samples);
          for (const [offset, name] of [[0, 'RIFF'], [8, 'WAVE'], [12, 'fmt '], [36, 'data']]) {
            bytes.set(new TextEncoder().encode(name), offset);
          }
          const header = new DataView(bytes.buffer);
          header.setUint32(4, 36 + samples, true);
          header.setUint32(16, 16, true);
          header.setUint16(20, 1, true); // PCM
          header.setUint16(22, 1, true); // Mono
          header.setUint32(24, rate, true);
          header.setUint32(28, rate, true);
          header.setUint16(32, 1, true); // One byte per sample
          header.setUint16(34, 8, true);
          header.setUint32(40, samples, true);
          bytes.fill(128, 44);
          const v = document.body.appendChild(document.createElement('video'));
          const url = URL.createObjectURL(new Blob([bytes], {type:'audio/wav'}));
          const seeked = () => new Promise(resolve => v.addEventListener('seeked', resolve, {once:true}));
          const seek = async time => { const done = seeked(); v.currentTime = time; await done; };
          Object.assign(v, { src:url, muted:true, volume:.35, loop:true });
          try {
            await v.play();
            await seek(.5);
            const snapshot = xShotPrepareVideo(v,false);
            Object.assign(v, { loop:false, volume:1, muted:false });
            await seek(0);
            const restored = seeked();
            xShotRestoreVideo(snapshot);
            await restored;
            const playing = !v.paused && v.loop && v.muted && v.volume === .35 &&
              snapshot.time >= .5 && Math.abs(v.currentTime - snapshot.time) < .06;
            v.pause();
            xShotRestoreVideo(xShotPrepareVideo(v,true));
            v.remove();
            xShotRestoreVideo(snapshot);
            return [playing, v.paused];
          } finally {
            v.remove();
            URL.revokeObjectURL(url);
          }
        }""")
        self.assertEqual(result, [True, True])

    def test_focused_png_clipboard(self):
        self.select()
        self.ctx.grant_permissions(["clipboard-read", "clipboard-write"], origin="https://x.com")
        result = self.page.evaluate("""async () => {
          const c=document.createElement('canvas'); c.width=13; c.height=7;
          const copied=await request('X_SHOT_COPY',{dataUrl:c.toDataURL()});
          if(!copied.ok) throw Error(copied.error);
          const [item]=await navigator.clipboard.read();
          const bitmap=await createImageBitmap(await item.getType('image/png'));
          return [bitmap.width,bitmap.height];
        }""")
        self.assertEqual(result, [13, 7])

    def test_all_toast_kinds_animate_and_progress_updates_stay_still(self):
        self.page.emulate_media(reduced_motion="no-preference")
        self.page.add_style_tag(path=str(ROOT / "content.css"))
        self.script("content.js")
        result = self.page.evaluate("""async () => {
          const entering = toast => toast.getAnimations().find(item => item instanceof CSSAnimation);
          const send = (kind, text) => respond({type:"X_SHOT_NOTICE", kind, text});
          const animations = {};
          let stableProgress = false;
          for (const kind of ["selection", "progress", "error", "info", "success"]) {
            await send(kind, kind);
            const toast = document.querySelector("#x-shot-toast");
            const motion = entering(toast);
            animations[kind] = motion?.playState === "running";
            await motion?.finished;
            if (kind === "progress") {
              await send(kind, "Frame 2");
              stableProgress = entering(toast) === motion && motion?.playState === "finished" &&
                toast.textContent === "Frame 2";
            }
          }
          return {animations, stableProgress};
        }""")
        self.assertEqual(result, {
            "animations": {"selection": True, "progress": True, "error": True, "info": True, "success": True},
            "stableProgress": True
        })

    def test_selection_toast_fades_out_when_selection_is_closed(self):
        self.page.emulate_media(reduced_motion="no-preference")
        self.page.add_style_tag(path=str(ROOT / "content.css"))
        self.script("content.js")
        result = self.page.evaluate("""async () => {
          const toggle = () => respond({type:"X_SHOT_ENTER"});
          await toggle();
          const toast = document.querySelector("#x-shot-toast");
          const animation = () => toast.getAnimations().find(item => item instanceof CSSAnimation);
          const enter = animation();
          await enter?.finished;
          await toggle();
          const leave = animation();
          await leave?.finished;
          return [enter?.effect.getTiming().duration || 0, leave?.effect.getTiming().duration || 0,
            getComputedStyle(toast).opacity];
        }""")
        self.assertGreater(result[0], 0)
        self.assertEqual(result[0], result[1])
        self.assertEqual(result[2], "0")

    def test_progress_toast_stays_hidden_when_capture_is_restored(self):
        self.page.add_style_tag(path=str(ROOT / "content.css"))
        self.select()
        self.assertTrue(self.page.evaluate("request('X_SHOT_PREPARE',{selection:selection.selection,stillOnly:true})")["ok"])
        result = self.page.evaluate("""async () => {
          await respond({type:"X_SHOT_NOTICE", kind:"progress", text:"Frame 1"});
          const toast = document.querySelector("#x-shot-toast");
          const wasHidden = getComputedStyle(toast).visibility === "hidden";
          await request("X_SHOT_RESTORE");
          return [wasHidden, getComputedStyle(toast).opacity, toast.getAnimations().length];
        }""")
        self.assertEqual(result, [True, "0", 0])

    def test_success_toast_animates_after_page_restore(self):
        self.page.emulate_media(reduced_motion="no-preference")
        self.page.add_style_tag(path=str(ROOT / "content.css"))
        self.select()
        prepared = self.page.evaluate("request('X_SHOT_PREPARE',{selection:selection.selection,stillOnly:true})")
        self.assertTrue(prepared["ok"], prepared)
        result = self.page.evaluate("""async () => {
          await respond({type:"X_SHOT_NOTICE",kind:"success",text:"已复制到剪贴板"});
          const toast = document.querySelector("#x-shot-toast");
          const hidden = getComputedStyle(toast).visibility === "hidden";
          const animation = () => toast.getAnimations().find(item => item instanceof CSSAnimation);
          const animatedWhileHidden = Boolean(animation());
          await request("X_SHOT_RESTORE");
          const entrance = animation();
          const icon = toast.querySelector(".x-shot-toast-icon");
          await entrance?.finished;
          const style = getComputedStyle(toast);
          const iconColor = getComputedStyle(icon).color.match(/\\d+/g).map(Number);
          const bg = style.backgroundColor.match(/[\\d.]+/g).map(Number);
          return {
            hidden, animatedWhileHidden,
            duration: entrance?.effect.getTiming().duration || 0,
            frosted: bg[0] === 34 && bg[1] === 34 && bg[2] === 34 && (bg[3] ?? 1) < 1 &&
              (style.backdropFilter || style.webkitBackdropFilter || "").includes("blur(12px)"),
            greenIcon: iconColor[1] > iconColor[0] && iconColor[1] > iconColor[2],
            visible: style.visibility === "visible" && style.opacity === "1",
            text: toast.textContent
          };
        }""")
        self.assertTrue(result["hidden"])
        self.assertFalse(result["animatedWhileHidden"])
        self.assertTrue(result["frosted"])
        self.assertTrue(result["greenIcon"])
        self.assertTrue(result["visible"])
        self.assertEqual(result["duration"], 400)
        self.assertEqual(result["text"], "已复制到剪贴板")

    def test_success_toast_exits_with_mirrored_motion(self):
        self.page.emulate_media(reduced_motion="no-preference")
        self.page.add_style_tag(path=str(ROOT / "content.css"))
        self.script("content.js")
        self.page.evaluate('respond({type:"X_SHOT_NOTICE",kind:"success",text:"已复制到剪贴板"})')
        read_motion = """async wait => {
          const toast = document.querySelector("#x-shot-toast");
          const motion = toast.getAnimations().find(item => item instanceof CSSAnimation);
          const duration = motion?.effect.getTiming().duration || 0;
          const frames = motion?.effect.getKeyframes().map(
            frame => [frame.computedOffset, frame.opacity, frame.transform]) || [];
          if (wait) await motion?.finished;
          return {duration, frames, opacity: getComputedStyle(toast).opacity};
        }"""
        entering = self.page.evaluate(read_motion, False)
        self.page.wait_for_function(
            "!document.querySelector('#x-shot-toast').classList.contains('visible')", timeout=6000
        )
        exiting = self.page.evaluate(read_motion, True)
        self.assertEqual(entering["duration"], 400)
        self.assertEqual(exiting["duration"], entering["duration"])
        self.assertEqual(len(exiting["frames"]), len(entering["frames"]))
        for incoming, outgoing in zip(reversed(entering["frames"]), exiting["frames"]):
            self.assertAlmostEqual(outgoing[0], 1 - incoming[0])
            self.assertEqual(outgoing[1:], incoming[1:])
        self.assertEqual(exiting["opacity"], "0")

    def test_success_toast_reduced_motion_preserves_green_and_checkmark(self):
        self.page.set_viewport_size({"width": 320, "height": 480})
        self.page.emulate_media(reduced_motion="reduce")
        self.page.add_style_tag(path=str(ROOT / "content.css"))
        self.script("content.js")
        result = self.page.evaluate("""async () => {
          await respond({type:"X_SHOT_NOTICE",kind:"success",
            text:"MP4 已保存至下载目录/X-Post-Video/x-post-1790518104794.mp4，请在文件管理器按 Ctrl+C"});
          const toast = document.querySelector("#x-shot-toast");
          const style = getComputedStyle(toast);
          const icon = toast.querySelector(".x-shot-toast-icon");
          const iconColor = getComputedStyle(icon).color.match(/\\d+/g).map(Number);
          const svgBox = icon.querySelector("svg").getBoundingClientRect();
          const box = toast.getBoundingClientRect();
          return {
            green: iconColor[1] > iconColor[0] && iconColor[1] > iconColor[2],
            checkVisible: svgBox.width > 0 && svgBox.height > 0,
            visible: style.opacity === "1",
            fits: box.left >= 0 && box.right <= innerWidth && toast.scrollWidth <= toast.clientWidth,
            animations: toast.getAnimations({subtree:true}).length
          };
        }""")
        self.assertEqual(result, {
            "green": True, "checkVisible": True, "visible": True, "fits": True, "animations": 0
        })
        hidden = self.page.evaluate("""() => {
          const toast = document.querySelector("#x-shot-toast");
          toast.classList.remove("visible");
          return [getComputedStyle(toast).opacity, toast.getAnimations({subtree:true}).length];
        }""")
        self.assertEqual(hidden, ["0", 0])
        other_notices = self.page.evaluate("""async () => {
          const toast = document.querySelector("#x-shot-toast");
          const results = [];
          for (const kind of ["selection", "progress", "error", "info"]) {
            await respond({type:"X_SHOT_NOTICE", kind, text:kind});
            results.push([getComputedStyle(toast).opacity, toast.getAnimations({subtree:true}).length]);
          }
          return results;
        }""")
        self.assertEqual(other_notices, [["1", 0]] * 4)

    def test_offscreen_png_encodes_without_the_document_canvas_encoder(self):
        self.page.route(
            "https://x.com/b/status/png-encode-worker.js",
            lambda route: route.fulfill(path=ROOT / "png-encode-worker.js", content_type="text/javascript"),
        )
        self.script("png-stitch.js")
        self.script("post-render.js")
        self.script("offscreen.js")
        for mode in ("stitch", "background"):
            with self.subTest(mode=mode):
                result = self.page.evaluate("""async mode => {
                  const toBlob = HTMLCanvasElement.prototype.toBlob;
                  HTMLCanvasElement.prototype.toBlob = () => { throw new Error("Document PNG encoder called"); };
                  const downloadFormat = mode === "stitch" ? "jpeg" : "webp";
                  const send = (type, fields) => handleMessage({
                    type, jobId:"png", outputAction:"both", downloadFormat, ...fields
                  });
                  try {
                    let result;
                    if (mode === "stitch") {
                      const canvas = Object.assign(document.createElement("canvas"), {width:48,height:32});
                      const ctx = canvas.getContext("2d");
                      ctx.fillStyle = "#3377bb";
                      ctx.fillRect(0, 0, 48, 32);
                      await send("X_SHOT_BEGIN", {capture:{width:48,height:32,top:0,left:0,cardPadding:true}});
                      await send("X_SHOT_FRAME", {dataUrl:canvas.toDataURL(), frame:{
                        scrollY:0, contentBottom:32, viewportWidth:48, viewportHeight:32
                      }});
                      result = await send("X_SHOT_FINISH", {asBlob:true});
                    } else {
                      result = await send("X_SHOT_RENDER_POSTS", {snapshot:{
                        posts:[{name:"Author",text:"Visible post",images:[],metrics:[]}]
                      }});
                    }
                    const blob = await fetch(result.blobUrl).then(response => response.blob());
                    const image = await createImageBitmap(blob);
                    const ctx = new OffscreenCanvas(image.width, image.height).getContext("2d");
                    ctx.drawImage(image, 0, 0);
                    const center = Array.from(ctx.getImageData(image.width >> 1, image.height >> 1, 1, 1).data);
                    const download = await fetch(result.downloadBlobUrl).then(response => response.blob());
                    const file = await createImageBitmap(download);
                    const output = {type:blob.type, size:[image.width,image.height],
                      downloadType:download.type, downloadSize:[file.width,file.height],
                      declared:[result.width,result.height], center};
                    file.close();
                    image.close();
                    return output;
                  } finally {
                    HTMLCanvasElement.prototype.toBlob = toBlob;
                    dispose();
                  }
                }""", mode)
                self.assertEqual(result["type"], "image/png")
                self.assertEqual(result["size"], result["declared"])
                self.assertEqual(result["downloadType"], "image/jpeg" if mode == "stitch" else "image/webp")
                self.assertEqual(result["downloadSize"], result["declared"])
                if mode == "stitch":
                    self.assertEqual(result["size"], [88, 72])
                    self.assertEqual(result["center"], [51, 119, 187, 255])

    def test_real_mp4_audio_video(self):
        self.script("png-stitch.js")
        self.script("offscreen.js")
        check_recording(self, self.page)


if __name__ == "__main__":
    unittest.main(verbosity=2)
