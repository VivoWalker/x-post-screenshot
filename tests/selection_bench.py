"""Compare one selection refresh on identical local Chromium fixtures."""
import argparse
import os
from pathlib import Path
import shutil
from statistics import median
import subprocess

from playwright.sync_api import sync_playwright


ROOT = Path(__file__).resolve().parents[1]
PAGE = '<main data-testid="primaryColumn"></main><style>article{width:420px;min-height:90px}</style>'
CASES = [
    ("steady", 20, 10, 0, False, False),
    ("early replaced", 100, 10, 1, False, True),
    ("recycled", 100, 20, 10, False, False),
    ("evicted stress", 400, 200, 200, True, False),
]

FIXTURE = """({posts, picks, moved, missing, early, samples}) => {
  window.chrome = {runtime: {onMessage: {addListener() {}}}};
  const column = document.querySelector("main");
  const card = id => {
    const article = document.createElement("article");
    article.dataset.testid = "tweet";
    article.innerHTML = '<div data-testid="User-Name"><a href="/fixture/status/' + id +
      '"><time>11:00</time></a></div><div data-testid="tweetText">Fixture post</div>';
    return article;
  };
  const articles = Array.from({length: posts}, (_, index) => card(index + 1));
  column.append(...articles);
  const entries = Array.from({length: picks}, (_, index) => {
    const slot = early && index === 0 ? 3 : posts - picks + index;
    const retained = articles[slot];
    const id = String(missing ? posts + index + 1 : slot + 1);
    const original = index < moved ? card(id) : retained;
    let expected = missing ? null : retained;
    if (!missing && moved && (index === 0 || index === moved)) {
      const duplicate = card(id);
      retained.before(duplicate);
      column.firstElementChild.remove(); // Keep the fixture at the requested post count.
      if (index === 0) expected = duplicate; // Replacements use the first matching card.
      // A connected original remains selected even when a duplicate comes first.
    }
    const box = document.createElement("div");
    box.className = "x-shot-selection-box";
    document.documentElement.append(box);
    return {id, original, expected, box};
  });
  const measure = () => {
    const selection = new Map(entries.map(({id, original, box}) => [id, {article: original, box}]));
    const started = performance.now();
    window.benchRefresh(selection);
    const elapsed = performance.now() - started;
    for (const {id, expected, box} of entries) {
      if ((selection.get(id).article ?? null) !== expected || box.hidden !== !expected) {
        throw new Error("Selection changed for fixture status " + id);
      }
    }
    return elapsed;
  };
  window.benchRun = () => {
    for (let warmup = 0; warmup < 4; warmup++) measure();
    const times = Array.from({length: samples}, measure);
    // Count separately, so the timing never pays for instrumentation.
    let reads = 0;
    const getStatusId = window.getStatusId;
    try {
      window.getStatusId = article => {
        reads++;
        return getStatusId(article);
      };
      measure();
    } finally {
      window.getStatusId = getStatusId;
    }
    return {times, reads};
  };
}"""


def read_sources(base):
    path = Path(base)

    def read(name):
        if path.is_file():
            target = path if name == "content.js" else path.with_name(name)
            if name == "content.css" and not target.is_file():
                target = ROOT / name
            return target.read_text(encoding="utf-8")
        return subprocess.check_output(
            ["git", "-c", f"safe.directory={ROOT.as_posix()}", "show", "--end-of-options", f"{base}:{name}"],
            cwd=ROOT, encoding="utf-8",
        )

    source = read("content.js")
    shared = None if "function getStatusId(" in source else read("dom-shared.js")
    return source, shared, read("content.css")


def run_fixture(browser, sources, config):
    source, shared, styles = sources
    marker = "  function refreshPicks() {"
    if source.count(marker) != 1:
        raise ValueError("Expected one refreshPicks function in content.js")
    hook = "  window.benchRefresh = picks => { state.picks = picks; refreshPicks(); };\n"
    page = browser.new_page()
    try:
        page.route("https://x.com/**", lambda route: route.fulfill(content_type="text/html", body=PAGE))
        page.goto("https://x.com/home")
        page.add_style_tag(content=styles)
        page.evaluate(FIXTURE, config)
        if shared:
            page.add_script_tag(content=shared)
        page.add_script_tag(content=source.replace(marker, hook + marker, 1))
        result = page.evaluate("benchRun()")
        return median(result["times"]), result["reads"]
    finally:
        page.close()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--base", required=True, help="Baseline Git revision or path to content.js")
    parser.add_argument("--samples", type=int, default=15, help="Measured selection refreshes per version")
    args = parser.parse_args()
    if args.samples < 3:
        parser.error("--samples must be at least 3")
    base = read_sources(args.base)
    current = read_sources(ROOT / "content.js")
    with sync_playwright() as playwright:
        browser = playwright.chromium.launch(executable_path=os.getenv("CHROMIUM") or shutil.which("chromium"))
        try:
            print(f"Chromium {browser.version}, median of {args.samples} samples per version")
            print("case (posts/picks)    base ms    current ms   speedup   permalink reads (base -> current)")
            for label, posts, picks, moved, missing, early in CASES:
                config = dict(posts=posts, picks=picks, moved=moved, missing=missing, early=early, samples=args.samples)
                before, base_reads = run_fixture(browser, base, config)
                after, current_reads = run_fixture(browser, current, config)
                speedup = f"{before / after:.2f}x" if after else "below timer resolution"
                print(f"{label:14} ({posts:3}/{picks:3})  {before:8.2f}   {after:10.2f}   "
                      f"{speedup:>7}   {base_reads:,} -> {current_reads:,}")
        finally:
            browser.close()


if __name__ == "__main__":
    main()
