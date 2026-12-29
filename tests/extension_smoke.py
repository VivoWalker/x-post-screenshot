"""Load the actual Chrome distribution in a disposable Playwright profile."""
import os
from pathlib import Path
import subprocess
from tempfile import TemporaryDirectory
import unittest

from playwright.sync_api import expect, sync_playwright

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
                str(Path(tmp) / "profile"), channel="chromium", headless=True,
                executable_path=os.getenv("EXT_CHROMIUM"),
                args=[f"--disable-extensions-except={package}", f"--load-extension={package}"])
            try:
                self.check_capture(context)
            finally:
                context.close()

    def check_capture(self, context):
        worker = (context.service_workers or [context.wait_for_event("serviceworker", timeout=10000)])[0]
        page = context.pages[0]
        page.route("**/*", lambda route: route.abort())
        page.route(URL, lambda route: route.fulfill(content_type="text/html", body=PAGE))
        page.goto(URL)
        # Don't change the developer's system clipboard. Only read/write in isolated CI.
        clipboard = os.getenv("XSHOT_TEST_CLIPBOARD") == "1"
        if clipboard:
            context.grant_permissions(["clipboard-read", "clipboard-write"], origin="https://x.com")
        worker.evaluate("action => chrome.storage.local.set({outputAction:action, exportScale:'1'})",
                        "both" if clipboard else "download")
        for _ in range(12):
            result = worker.evaluate("() => enterSelectionMode(undefined, chromeSelectionOptions)")
            self.assertTrue(result["started"])
            expect(page.locator("#x-shot-toast")).to_contain_text("后台 PNG")
            with page.expect_download(timeout=10000) as download:
                page.locator("[data-testid=tweetText]").click()
            image = download.value.path().read_bytes()
            self.assertEqual(image[:8], b"\x89PNG\r\n\x1a\n")
            self.assertEqual(int.from_bytes(image[16:20], "big"), 400)
            height = int.from_bytes(image[20:24], "big")
            self.assertTrue(140 < height < 300, height)
            self.assertEqual(page.locator("textarea").input_value(), "Unsent draft")
            self.assertEqual(page.evaluate("scrollY"), 0)
            expect(page.locator("#x-shot-toast")).to_contain_text("已发起下载")
            if clipboard:
                dimensions = page.evaluate("""async () => {
                    const [item] = await navigator.clipboard.read();
                    const png = await createImageBitmap(await item.getType('image/png'));
                    return [png.width, png.height];
                }""")
                self.assertEqual(dimensions, [400, height])
            # Wait for the controller's release handshake, not just the notification.
            idle = worker.evaluate("""async () => {
              for (let i = 0; i < 100; i++) {
                if (!activeCapture && !pendingBackgroundJobs.length) return true;
                await new Promise(resolve => setTimeout(resolve, 25));
              }
              return false;
            }""")
            self.assertTrue(idle, "capture did not release its job")
            self.assertEqual(worker.evaluate("""async () => (await chrome.runtime.getContexts({
                contextTypes: ['OFFSCREEN_DOCUMENT']
            })).length"""), 1)


if __name__ == "__main__":
    unittest.main(verbosity=2)
