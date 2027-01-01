"""Compare local background PNGs with a Git revision. All network responses are simulated."""
import argparse
import os
from pathlib import Path
import shutil
from statistics import median
import subprocess

from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parents[1]
RUN = """async ({count}) => {
  const articles = [...document.querySelectorAll('article')];
  const start = performance.now();
  const posts = window.xShotReadPosts ? xShotReadPosts(articles) : articles.map(a => xShotReadPost(a));
  const read = performance.now() - start;
  const result = await xShotRenderPostSnapshot({posts, multi: count > 1, dpr: 2});
  const total = performance.now() - start;
  const image = await createImageBitmap(result.blob);
  const ctx = new OffscreenCanvas(image.width, image.height).getContext('2d');
  ctx.drawImage(image,0,0);
  image.close();
  const pixels = ctx.getImageData(0,0,result.width,result.height).data;
  const hash = await crypto.subtle.digest("SHA-256", pixels);
  return {read, total, size:[result.width,result.height], hash:[...new Uint8Array(hash)]};
}"""

SETUP = """async ({count, delay, lines}) => {
  const src = i => 'https://pbs.twimg.com/media/test' + i + '.png';
  const canvas = document.createElement("canvas");
  canvas.width = 320;
  canvas.height = 160;
  const ctx = canvas.getContext("2d");
  const pictures = new Map();
  for (let i = 0; i < count * 2; ++i) {
    ctx.fillStyle = 'hsl(' + i * 41 + ' 70% 55%)';
    ctx.fillRect(0,0,320,160);
    pictures.set(src(i), await new Promise(resolve => canvas.toBlob(resolve)));
  }
  window.fetch = async url => {
    if (!pictures.has(url)) throw Error('Unexpected URL');
    await new Promise(resolve => setTimeout(resolve, delay));
    return new Response(pictures.get(url));
  };
  document.body.innerHTML = Array.from({length:count}, (_, i) =>
    '<article style="width:440px;font:15px/20px Arial">' +
    '<header data-testid="User-Name"><a href="/fixture/status/' + (i+1) + '"><time>Author ' + i + '</time></a></header>' +
    '<div data-testid="tweetText">' + '<div>Sample text 123</div>'.repeat(lines) + '</div>' +
    '<div style="width:40px;height:40px;background:center/cover url(' + src(i*2) + ')"></div>' +
    '<img style="display:block" width="320" height="160" src="' + src(i*2+1) + '">' +
    '<footer>Reply • Like</footer></article>').join('');
}"""


def sample(browser, revision, config, samples):
    page = browser.new_page()
    try:
        page.route("**/*", lambda r: r.fulfill(content_type="text/html", body="<body></body>")
                   if r.request.is_navigation_request() else r.abort())
        page.goto("https://x.com/home")
        # Older tags had no shared module. Newer snapshots must use the
        # exact helpers shipped with that revision, as in the extension.
        has_shared = bool(subprocess.check_output(
            ["git", "ls-tree", "--name-only", "--end-of-options", revision, "--", "dom-shared.js"],
            cwd=ROOT)) if revision else (ROOT / "dom-shared.js").is_file()
        for file in ("dom-shared.js", "post-snapshot.js", "post-render.js"):
            if file == "dom-shared.js" and not has_shared:
                continue
            source = subprocess.check_output(["git", "show", "--end-of-options", f"{revision}:{file}"],
                                             cwd=ROOT, encoding="utf-8") if revision else (ROOT / file).read_text("utf-8")
            page.add_script_tag(content=source)
        page.evaluate(SETUP, config)
        page.evaluate(RUN, config)
        return [page.evaluate(RUN, config) for _ in range(samples)]
    finally:
        page.close()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--base", required=True)
    parser.add_argument("--samples", type=int, default=5)
    args = parser.parse_args()
    if args.samples < 1:
        parser.error("--samples must be positive")
    with sync_playwright() as playwright:
        browser = playwright.chromium.launch(executable_path=os.getenv("CHROMIUM") or shutil.which("chromium"))
        print(browser.version, "medians in ms, excluding browser messaging and clipboard", flush=True)
        for count, delay, lines in [(1, 100, 2), (4, 100, 2), (8, 0, 2), (1, 0, 90)]:
            config = dict(count=count, delay=delay, lines=lines)
            before, after = [sample(browser, rev, config, args.samples) for rev in (args.base, None)]
            if not all(r["size"] == before[0]["size"] and r["hash"] == before[0]["hash"] for r in before + after):
                raise RuntimeError(f"PNG pixels changed for {config}")
            print(config, before[0]["size"], "identical pixels", *(
                f"{key}: {median(r[key] for r in before):.1f} -> {median(r[key] for r in after):.1f}"
                for key in ("read", "total")), flush=True)
        browser.close()


if __name__ == "__main__":
    main()
