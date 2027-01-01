"""Load the actual Chrome distribution in a disposable Playwright profile."""
import base64
import os
from pathlib import Path
import subprocess
from tempfile import TemporaryDirectory
import unittest

from playwright.sync_api import expect, sync_playwright

from mp4_fixture import check_recording

ROOT = Path(__file__).resolve().parents[1]
URL = "https://x.com/alice/status/42"
PAGE = """<meta charset="utf-8">
<style>body {margin:0;height:2400px} article {width:400px;background:#fff}
[data-testid=tweetText] {min-height:140px;background:#22aa55}</style>
<main data-testid="primaryColumn"><article data-testid="tweet">
<div data-testid="User-Name">Alice @alice</div>
<a href="/alice/status/42"><time>Today</time></a>
<div data-testid="tweetText">A green post</div>
<div role="group"><button data-testid="reply">2</button></div>
<a href="/alice/status/42/quotes">View quotes</a>
<div style="height:300px;background:red"><div data-testid="Tweet-User-Avatar">Me</div>
<form><textarea>Unsent draft</textarea></form></div>
</article></main>"""


class ExtensionSmoke(unittest.TestCase):
    def test_packaged_background_capture(self):
        with TemporaryDirectory() as tmp, sync_playwright() as pw:
            subprocess.run([
                "node", "-e", "require('./scripts/pack').packAll(process.argv[1], {writeFiles:false})", tmp
            ], cwd=ROOT, check=True)
            package = Path(tmp) / "chrome"
            context = pw.chromium.launch_persistent_context(
                str(Path(tmp) / "profile"), channel="chromium", headless=True, device_scale_factor=1.25,
                executable_path=os.getenv("EXT_CHROMIUM"),
                args=["--autoplay-policy=no-user-gesture-required",
                      f"--disable-extensions-except={package}", f"--load-extension={package}"])
            try:
                self.check_capture(context)
                self.check_work_tabs(context)
                # Keep PNG verification independent of local ffprobe availability.
                processor = context.new_page()
                processor.goto(context.service_workers[0].url.rsplit("/", 1)[0] + "/offscreen.html")
                with self.subTest(processor="packaged MP4"):
                    check_recording(self, processor)
            finally:
                context.close()

    def check_work_tabs(self, context):
        worker = context.service_workers[0]
        # Start at about:blank so Playwright can intercept the first X navigation.
        # Headless Chromium emulates foreground visibility for every page. Only
        # stub that DOM flag. Activation, messaging and cleanup use real tab APIs.
        start = """async postId => {
          const [origin] = await chrome.tabs.query({active:true, currentWindow:true});
          const controller = new AbortController();
          const job = {tabId:origin.id, windowId:origin.windowId, url:origin.url, controller,
            step: (fn, ms=5000) => bounded(fn(), ms, controller.signal)};
          const create = chrome.tabs.create.bind(chrome.tabs);
          chrome.tabs.create = async options => {
            chrome.tabs.create = create;
            const ready = new Promise(resolve => self.pageReady = resolve);
            const tab = await create({...options, url:"about:blank"});
            await ready;
            await chrome.scripting.executeScript({target:{tabId:tab.id},
              func:() => { Object.defineProperty(document, "hidden", {value:true}); }});
            return tab;
          };
          self.testRead = readPostInWorkTab(job, postId)
            .then(posts => posts[0].text, error => error.message);
        }"""
        for post_id, body in [("42", PAGE), ("43", "<main>Still loading</main>")]:
            url = "https://x.com/i/web/status/" + post_id
            with context.expect_page() as opened:
                worker.evaluate(start, post_id)
            work = opened.value
            work.route(url, lambda route: route.fulfill(content_type="text/html", body=body))
            work.goto(url)
            worker.evaluate("self.pageReady()")
            if post_id == "42":
                self.assertEqual(worker.evaluate("self.testRead"), "A green post")
                self.assertFalse(worker.evaluate("url => chrome.tabs.query({url})", url))
            else:
                worker.evaluate("""async () => {
                  for (let i = 0; i < 100; i++) {
                    const entries = await chrome.storage.session.get();
                    if (Object.entries(entries).some(([k,v]) => k.startsWith("backgroundWorkTab:") && v === "43")) return;
                    await new Promise(resolve => setTimeout(resolve, 25));
                  }
                  throw Error("work tab was never registered");
                }""")
                work.bring_to_front()
                self.assertIn("标签页", worker.evaluate("self.testRead"))
                self.assertFalse(work.is_closed())
                self.assertEqual(work.url, url)
                work.close()

    def check_settings(self, context, worker):
        options = context.new_page()
        url = worker.url.rsplit("/", 1)[0] + "/options.html"
        options.goto(url)
        commands = options.evaluate("chrome.commands.getAll()")
        shortcut, = [c["shortcut"] for c in commands if c["name"] == "start-capture"]
        expect(options.locator("#current-shortcut")).to_have_text(shortcut or "未设置")
        scale = options.locator("#export-scale")
        scale.select_option("3")
        options.wait_for_function("async () => (await chrome.storage.local.get('exportScale')).exportScale === '3'")
        options.goto(url + "?popup=1")
        expect(scale).to_have_value("3")
        if shortcut:
            expect(options.locator("#popup-shortcut")).to_have_text(shortcut)
        scale.select_option("1")
        expect(scale).to_be_enabled()
        options.goto(url)
        expect(scale).to_have_value("1")
        # Replace only the native dialog. Exercise the packaged control and storage listener.
        options.evaluate("""() => {
          chrome.permissions.request = async ({permissions}) => {
            window.requested = permissions;
            return false;
          };
        }""")
        options.locator("#mp4-enabled").click()
        expect(options.locator("#mp4-status")).to_contain_text("未授予")
        expect(options.locator("#mp4-enabled")).not_to_be_checked()
        self.assertCountEqual(options.evaluate("window.requested"), ["downloads", "tabCapture"])
        # Simulate a stale opt-in after revocation. Use real permissions and worker APIs.
        allowed = worker.evaluate("""async () => {
          await chrome.storage.local.set({mp4Enabled:true});
          await chrome.permissions.remove({permissions:['downloads','tabCapture']});
          return (await chromeSelectionOptions()).recordMp4;
        }""")
        self.assertFalse(allowed)
        options.reload()
        expect(options.locator("#mp4-enabled")).to_be_enabled()
        expect(options.locator("#mp4-enabled")).not_to_be_checked()
        options.close()

    def check_capture(self, context):
        worker = (context.service_workers or [context.wait_for_event("serviceworker", timeout=10000)])[0]
        page = context.pages[0]
        page.route("**/*", lambda route: route.abort())
        page.route(URL, lambda route: route.fulfill(content_type="text/html", body=PAGE))
        page.goto(URL)
        self.check_settings(context, worker)
        page.bring_to_front()
        self.assertAlmostEqual(page.evaluate("devicePixelRatio"), 1.25, places=2)
        # Don't change the developer's system clipboard. Only read/write in isolated CI.
        clipboard = os.getenv("XSHOT_TEST_CLIPBOARD") == "1"
        if clipboard:
            context.grant_permissions(["clipboard-read", "clipboard-write"], origin="https://x.com")
        # Exercise downloads on the cold and warm paths without depending on
        # Chromium allowing a burst of automatic downloads from one origin.
        for index in range(12):
            download_expected = not clipboard or index in (0, 11)
            action = ("both" if download_expected else "copy") if clipboard else "download"
            print(f"capture {index+1}/12, action={action}", flush=True)
            download_format = "webp" if index == 11 else "png"
            worker.evaluate("opts => chrome.storage.local.set(opts)", {
                "outputAction": action, "exportScale": "1", "downloadFormat": download_format,
            })
            width = 400 + index  # detect stale clipboard contents
            page.locator("article").evaluate("(el,w) => el.style.width = w + 'px'", width)
            if index == 6:
                # Simulate loss of a warm offscreen document between captures.
                worker.evaluate("() => chrome.offscreen.closeDocument()")
            result = worker.evaluate("() => enterSelectionMode(undefined, chromeSelectionOptions)")
            self.assertTrue(result["started"])
            expect(page.locator("#x-shot-toast")).to_contain_text("后台 PNG")
            body = page.locator("[data-testid=tweetText]")
            toast = page.locator("#x-shot-toast")
            height = None
            if download_expected:
                with page.expect_download(timeout=10000) as download:
                    body.click()
                    expect(toast).to_contain_text("已发起下载")
                image = download.value.path().read_bytes()
                self.assertTrue(download.value.suggested_filename.endswith("." + download_format))
                if download_format == "webp":
                    self.assertEqual(image[:4] + image[8:12], b"RIFFWEBP")
                else:
                    self.assertEqual(image[:8], bytes.fromhex("89504e470d0a1a0a"))
                file_width, height = page.evaluate("""async encoded => {
                  const bytes = Uint8Array.from(atob(encoded), c => c.charCodeAt(0));
                  const image = await createImageBitmap(new Blob([bytes]));
                  const size = [image.width, image.height];
                  image.close();
                  return size;
                }""", base64.b64encode(image).decode("ascii"))
                self.assertEqual(file_width, width)
                self.assertTrue(140 < height < 300, height)
            else:
                body.click()
                expect(toast).to_contain_text("已复制")
            self.assertEqual(page.locator("textarea").input_value(), "Unsent draft")
            self.assertEqual(page.evaluate("scrollY"), 0)
            if clipboard:
                dimensions = page.evaluate("""async () => {
                    const [item] = await navigator.clipboard.read();
                    const png = await createImageBitmap(await item.getType('image/png'));
                    return [png.width, png.height];
                }""")
                self.assertEqual(dimensions[0], width)
                self.assertTrue(140 < dimensions[1] < 300)
                if download_expected:
                    self.assertEqual(dimensions[1], height)
            # Wait for the controller's release handshake, not just the notification.
            idle = worker.evaluate("""async () => {
              for (let i = 0; i < 100; i++) {
                if (!activeCapture && !pendingBackgroundJobs.length) return true;
                await new Promise(resolve => setTimeout(resolve, 25));
              }
              return false;
            }""")
            self.assertTrue(idle, "capture did not release its job")
            worker_timings = worker.evaluate("() => globalThis.__xShotLastTimings")
            self.assertIsInstance(worker_timings, dict)
            for key in ("queueMs", "workTabCount", "completeMs", "offscreenMs", "renderIpcMs", "blobMs", "deliverMs", "workerTotalMs"):
                value = worker_timings.get(key)
                self.assertTrue(isinstance(value, (int, float)) and not isinstance(value, bool), (key, value))
                self.assertGreaterEqual(value, 0)
            self.assertEqual(worker_timings.get("offscreenCold"), index in (0, 6))
            render_timings = worker_timings.get("render")
            self.assertIsInstance(render_timings, dict)
            for key in ("assetsMs", "slowestImageMs", "measureMs", "svgMs", "encodeMs", "totalMs"):
                value = render_timings.get(key)
                self.assertTrue(isinstance(value, (int, float)) and not isinstance(value, bool), (key, value))
                self.assertGreaterEqual(value, 0)
            print(
                f"  timings workerTotal={worker_timings['workerTotalMs']}ms complete={worker_timings['completeMs']}ms "
                f"offscreen={worker_timings['offscreenMs']}ms(cold={worker_timings['offscreenCold']}) "
                f"render={render_timings['totalMs']}ms(workerCold={render_timings.get('workerCold')},"
                f"assets={render_timings['assetsMs']},slowestImage={render_timings['slowestImageMs']},fonts={render_timings.get('fontsMs')},"
                f"measure={render_timings['measureMs']},svg={render_timings['svgMs']},encode={render_timings['encodeMs']}) "
                f"deliver={worker_timings['deliverMs']}ms",
                flush=True,
            )
            self.assertEqual(worker.evaluate("""async () => (await chrome.runtime.getContexts({
                contextTypes: ['OFFSCREEN_DOCUMENT']
            })).length"""), 1)


if __name__ == "__main__":
    unittest.main(verbosity=2)
