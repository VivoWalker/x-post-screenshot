"""Run with Python Playwright and Chromium (set CHROMIUM to use an installed browser)."""
import os
from pathlib import Path
import shutil
import unittest

from playwright.sync_api import sync_playwright


ROOT = Path(os.getenv("XSHOT_EXTENSION_ROOT") or Path(__file__).resolve().parents[1]).resolve()
URL = 'https://x.com/author/status/42'
PHOTO = 'https://pbs.twimg.com/media/'
POSTER = 'https://pbs.twimg.com/ext_tw_video_thumb/2/pu/img/poster.jpg'
CHROME = Path('C:/Program Files/Google/Chrome/Application/chrome.exe')


class PostSnapshotSmoke(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.pw = sync_playwright().start()
        if os.getenv("XSHOT_BROWSER") == "firefox":
            cls.browser = cls.pw.firefox.launch()
        else:
            cls.browser = cls.pw.chromium.launch(executable_path=(
                os.getenv('CHROMIUM') or shutil.which('chromium') or (str(CHROME) if CHROME.is_file() else None)
            ))
        print(cls.browser.browser_type.name, cls.browser.version, flush=True)

    @classmethod
    def tearDownClass(cls):
        cls.browser.close()
        cls.pw.stop()

    def setUp(self):
        self.context = self.browser.new_context()
        self.page = self.context.new_page()
        self.page.route('**/*', lambda route: route.abort())
        self.page.route(URL, lambda route: route.fulfill(body='<meta charset="utf-8">', content_type='text/html'))
        self.page.goto(URL)
        self.page.evaluate('window.chrome = {runtime:{onMessage:{addListener(){}}, sendMessage:async () => ({})}}')
        if (ROOT / 'dom-shared.js').is_file():
            self.page.add_script_tag(path=ROOT / 'dom-shared.js')
        self.page.add_script_tag(path=ROOT / 'content.js')
        if (ROOT / 'post-snapshot.js').is_file():
            self.page.add_script_tag(path=ROOT / 'post-snapshot.js')

    def tearDown(self):
        self.context.close()

    def snapshot(self):
        self.assertEqual(self.page.evaluate('typeof xShotReadPost'), 'function')
        return self.page.locator('#post').evaluate('(post) => xShotReadPost(post)')

    def load(self):
        self.assertEqual(self.page.evaluate('typeof xShotLoadPost'), 'function')
        return self.page.locator('#post').evaluate('(post) => xShotLoadPost(post, new AbortController().signal)')

    def test_reads_text_author_translation_and_quote_without_changing_the_page(self):
        self.page.set_content(f'''<style>body {{background: rgb(21, 32, 43)}}</style><main>
        <article id="post" data-testid="tweet">
          <div data-testid="Tweet-User-Avatar"><img src="https://pbs.twimg.com/profile_images/1/avatar.jpg"></div>
          <div data-testid="User-Name"><a href="/author"><span>Author</span></a><a href="/author">@author</a>
            <a href="/author/status/42"><time datetime="2026-12-04T03:00:00Z">Dec 4</time></a></div>
          <div data-testid="replyContext">Replying to @someone</div>
          <div data-testid="tweetText"><span>First</span><img alt="👋" src="https://abs.twimg.com/emoji/v2/svg/1f44b.svg"><br>Second\n\n第三</div>
          <div data-testid="tweetTranslation"><span>Translated from English</span><div data-testid="tweetText">翻译<br>第二行</div></div>
          <a href="/author/status/42/photo/1"><div data-testid="tweetPhoto"><img alt="photo" src="{PHOTO}main?format=jpg&amp;name=small"></div></a>
          <div role="link" tabindex="0">
            <div data-testid="User-Name"><a href="/quoted">Quoted</a><a href="/quoted">@quoted</a>
              <a href="/quoted/status/50"><time>Dec 2</time></a></div>
            <div data-testid="tweetText">Quote text</div>
            <a href="/quoted/status/50/photo/1"><img alt="quote photo" src="{PHOTO}quote"></a>
          </div>
          <div role="group"><button data-testid="reply" aria-label="5 Replies. Reply"></button>
            <button data-testid="unlike"><span>1.2K</span></button>
            <a href="/author/status/42/analytics" aria-label="2,360 views"></a></div>
        </article></main>''')
        before = self.page.content()
        post = self.snapshot()
        self.assertEqual(self.page.content(), before)
        self.assertEqual(self.page.evaluate('xShotReadPostTheme()'), 'dark')
        self.assertEqual([post[k] for k in ('id', 'name', 'handle', 'time', 'reply')],
                         ['42', 'Author', '@author', 'Dec 4', True])
        self.assertTrue(post['avatar'].endswith('/avatar.jpg'))
        self.assertEqual(post['text'], 'First👋\nSecond\n\n第三')
        self.assertEqual(post['translation'], '翻译\n第二行')
        self.assertEqual(post['metrics'], [{'label': 'reply', 'value': '5'}, {'label': 'like', 'value': '1.2K'},
                                           {'label': 'view', 'value': '2,360'}])
        self.assertEqual(post['images'], [{'src': PHOTO + 'main?format=jpg&name=small', 'alt': 'photo', 'slot': 'photo/1'}])
        self.assertEqual([post['quote'][k] for k in ('id', 'name', 'text', 'images')],
                         ['50', 'Quoted', 'Quote text', [{'src': PHOTO + 'quote', 'alt': 'quote photo', 'slot': 'photo/1'}]])
        self.assertFalse(post['needsLoad'])

    def test_xds_repost_excludes_inner_reply_composer(self):
        self.page.set_content(f"""<main><li><div role="article" data-href="/author/status/42">
          <article id="post" role="none">
            <div id="row-social">Other reposted</div>
            <article role="none">
              <a href="/author/status/42" id="row-time">4小时</a>
              <div data-slot="post-text">Published</div>
              <form><div role="textbox" contenteditable="true">Unsent draft</div>
                <div data-testid="tweetPhoto"><img src="{PHOTO}draft"></div></form>
            </article>
          </article></div></li></main>""")
        post = self.snapshot()
        self.assertEqual(post["text"], "Published")
        self.assertNotIn("Unsent draft", str(post["render"]))
        self.assertEqual(post["images"], [])

    def test_snapshot_and_media_scan_exclude_remounted_and_hidden_reply_drafts(self):
        self.page.set_content(f"""<article id="post">
          <a href="/author/status/42"><time>today</time></a>
          <div data-testid="tweetText">Published</div>
          <form><textarea>Old draft</textarea></form>
          <form><div role="textbox" contenteditable="plaintext-only">New draft</div>
            <div data-testid="tweetPhoto"><img src="{PHOTO}draft"></div>
            <div data-testid="quoteTweet"><div data-testid="tweetText">Quoted draft</div></div>
          </form>
          <form hidden><div role="textbox" contenteditable>Hidden draft</div>
            <img src="{PHOTO}hidden-draft"></form>
          <input type="text" value="Private draft">
          <input type="radio" checked>
        </article>""")
        before = self.page.locator("#post").inner_html()
        post = self.snapshot()
        self.assertEqual(post["text"], "Published")
        self.assertEqual(post["images"], [])
        self.assertIsNone(post["quote"])
        self.assertNotIn("draft", str(post))
        self.assertIn("checked", str(post["render"]))
        self.assertEqual(self.page.locator("#post").evaluate(
            'post => xShotPostMediaElements(post, "img").length'), 0)
        self.assertEqual(self.page.locator("#post").inner_html(), before)

    def test_xds_repost_reads_inner_post_without_losing_social_row_or_expanding_quotes(self):
        self.page.set_content(f'''<main><li><div role="article" data-href="/author/status/42">
          <article id="post" role="none">
            <div id="_r_1_-social"><a href="/other">Other reposted</a></div>
            <article role="none">
              <div class="x-middot-group"><a href="/author">Author</a><a href="/author">@author</a>
                <a href="/author/status/42" id="_r_1_-time">4小时</a></div>
              <div dir="auto" class="whitespace-pre-wrap"><span id="_r_1_-text">✨</span></div>
              <a href="/author/status/42/photo/1"><img src="{PHOTO}main"></a>
              <div role="group"><button data-engagement-action="like">1234</button></div>
            </article>
          </article></div></li></main>''')
        post = self.snapshot()
        self.assertFalse(post['needsLoad'])
        self.assertEqual([post[k] for k in ('id', 'name', 'handle', 'time', 'text')],
                         ['42', 'Author', '@author', '4小时', '✨'])
        self.assertEqual([image['src'] for image in post['images']], [PHOTO + 'main'])
        self.assertIn('Other reposted', str(post['render']))
        self.assertEqual(post['metrics'], [{'label': 'like', 'value': '1234'}])
        hidden = self.page.locator('#post').evaluate('el => xShotReadPost(el, {hideMetrics:true})')
        self.assertNotIn('1234', str(hidden['render']))
        self.page.locator('article article').evaluate('''el => el.insertAdjacentHTML('beforeend',
          `<div data-slot="embedded-tweet-frame" data-href="/quoted/status/51">
            <article role="none"><div dir="auto" class="whitespace-pre-wrap">Quote</div>
            <button data-testid="tweet-text-show-more-link">Show more</button></article>
          </div>`)''')
        post = self.snapshot()
        self.assertFalse(post['needsLoad'])
        self.assertEqual(post['quote']['id'], '51')
        self.assertTrue(post['quote']['needsLoad'])
        self.page.locator('article article').first.evaluate('''el => el.insertAdjacentHTML('beforeend',
          '<button data-testid="tweet-text-show-more-link">Show more</button>')''')
        self.assertTrue(self.snapshot()['needsLoad'])

    def test_reads_redesigned_post_and_keeps_quote_load_status_local(self):
        self.page.set_content(f'''<main><div role="link" data-href="/author/status/42" class="px-horizontal py-vertical">
          <article id="post">
            <div data-post-avatar="true"><a href="/author"><img src="https://pbs.twimg.com/profile_images/1/avatar.jpg"></a></div>
            <a href="/author"><span>Modern author</span></a><a href="/author">@author</a>
            <div dir="auto" class="whitespace-pre-wrap">Modern <a href="/unrelated/status/91">link</a><br>line 2</div>
            <video poster="{POSTER}"></video>
            <div data-slot="embedded-tweet-frame" role="link" data-href="/quoted/status/50">
              <article><a href="/quoted">Quoted</a><a href="/quoted">@quoted</a>
                <div dir="auto" class="whitespace-pre-wrap">Short…</div>
                <a id="quote-more" data-testid="tweet-text-show-more-link" href="/quoted/status/50">Show more</a>
              </article>
            </div>
            <button data-engagement-action="retweet"><span>3</span></button>
          </article></div></main>''')
        self.page.evaluate('''() => {
          window.quoteClicked = false;
          document.querySelector('#quote-more').addEventListener('click', (event) => {
            event.preventDefault(); window.quoteClicked = true;
          });
        }''')
        post = self.load()
        self.assertFalse(self.page.evaluate('quoteClicked'))
        self.assertEqual(self.page.evaluate('xShotReadPostTheme()'), 'light')
        self.assertEqual([post[k] for k in ('id', 'name', 'handle', 'text')],
                         ['42', 'Modern author', '@author', 'Modern link\nline 2'])
        self.assertEqual([item['src'] for item in post['images']], [POSTER])
        self.assertEqual(post['metrics'], [{'label': 'repost', 'value': '3'}])
        self.assertFalse(post['needsLoad'])
        self.assertEqual(post['quote']['id'], '50')
        self.assertTrue(post['quote']['needsLoad'])

    def test_expands_inline_main_and_quoted_text_even_if_the_post_is_replaced(self):
        self.page.set_content('''<main><article id="post"><a href="/author/status/42"><time>today</time></a>
          <div data-testid="tweetText">Short…</div><button data-testid="tweet-text-show-more-link">Show more</button>
          <div data-testid="quoteTweet" role="link" data-href="/quoted/status/50">
            <div data-testid="tweetText">Quote…</div><button data-testid="tweet-text-show-more-link">Show more</button>
          </div>
        </article></main>''')
        self.page.evaluate('''() => {
          window.requestAnimationFrame = () => { throw Error('animation frames are paused'); };
          document.querySelector('main').addEventListener('click', event => {
            if (!event.target.matches('button')) return;
            const isQuote = Boolean(event.target.closest('[data-testid="quoteTweet"]'));
            event.target.previousElementSibling.textContent = isQuote ? 'Full quote' : 'Full post';
            event.target.remove();
            const post = document.querySelector('#post');
            post.replaceWith(post.cloneNode(true));
          });
        }''')
        before = self.snapshot()
        self.assertTrue(before['needsLoad'])
        self.assertTrue(before['quote']['needsLoad'])
        post = self.load()
        self.assertEqual([post['text'], post['quote']['text']], ['Full post', 'Full quote'])
        self.assertFalse(post['needsLoad'])
        self.assertFalse(post['quote']['needsLoad'])

    def prepare_carousel(self, missing_last):
        self.page.set_content('''<style>
          .gallery {display: flex; width: 120px; overflow-x: auto; scroll-snap-type: x mandatory}
          .gallery a {flex: 0 0 120px; height: 40px; display: block; scroll-snap-align: start}
        </style><main><article id="post"><a href="/author/status/42"><time>today</time></a>
          <div data-testid="tweetText">Media</div><div class="gallery">
            <a href="/author/status/42/photo/1"><div data-testid="tweetPhoto"></div></a>
            <a href="/author/status/42/video/2"><div data-testid="videoPlayer"></div></a>
            <a href="/author/status/42/photo/3"><div data-testid="tweetPhoto"></div></a>
          </div></article></main>''')
        self.page.evaluate('''({photo, poster, missingLast}) => {
          window.requestAnimationFrame = () => { throw Error('animation frames are paused'); };
          const gallery = document.querySelector('.gallery');
          const update = () => {
            const selected = Math.round(gallery.scrollLeft / 120);
            Array.from(gallery.children).forEach((link, index) => {
              const slot = link.firstElementChild;
              slot.replaceChildren();
              if (index !== selected || (index === 2 && missingLast)) return;
              if (index === 1) {
                const video = document.createElement('video');
                video.poster = poster;
                slot.append(video);
              } else {
                const image = document.createElement('img');
                image.loading = 'lazy';
                image.src = photo + 'slide-' + (index + 1);
                slot.append(image);
              }
            });
          };
          gallery.addEventListener('scroll', update);
          gallery.scrollLeft = 120;
          update();
        }''', {'photo': PHOTO, 'poster': POSTER, 'missingLast': missing_last})

    def test_collects_each_lazy_slide_in_document_order_from_the_middle(self):
        self.prepare_carousel(missing_last=False)
        before = self.snapshot()
        self.assertEqual([item['src'] for item in before['images']], [POSTER])
        self.assertTrue(before['needsLoad'])
        self.assertEqual(self.page.locator('.gallery').evaluate('(element) => element.scrollLeft'), 120)
        post = self.load()
        self.assertEqual([item['src'] for item in post['images']], [PHOTO + 'slide-1', POSTER, PHOTO + 'slide-3'])
        self.assertFalse(post['needsLoad'])

    def test_adjacent_navigation_is_not_an_expansion_button(self):
        self.page.set_content("""<article id="post"><a href="/author/status/42"><time>now</time></a>
          <div data-testid="tweetText">Complete text</div><a href="/explore">Show more</a></article>""")
        self.assertFalse(self.snapshot()["needsLoad"])
        self.page.locator("#post a:last-child").evaluate("el => el.href='/author/status/42'")
        self.assertTrue(self.snapshot()["needsLoad"])
        self.assertEqual(self.load()["loadIssue"], "text")

    def test_retains_known_slides_when_one_never_loads(self):
        self.prepare_carousel(missing_last=True)
        post = self.load()
        self.assertEqual([item['src'] for item in post['images']], [PHOTO + 'slide-1', POSTER])
        self.assertTrue(post['needsLoad'])
        self.assertEqual(post["loadIssue"], "carousel")

    def test_flags_an_unmounted_final_slide_without_a_placeholder(self):
        self.prepare_carousel(missing_last=True)
        self.page.locator('.gallery a:last-child').evaluate('''link => {
          link.removeAttribute('href');
          link.firstElementChild.removeAttribute('data-testid');
        }''')
        post = self.load()
        self.assertEqual([item['src'] for item in post['images']], [PHOTO + 'slide-1', POSTER])
        self.assertTrue(post['needsLoad'])

    def test_work_page_recovers_only_matching_photo_slots_without_animation_frames(self):
        self.page.set_content(f"""<meta property="og:url" content="{URL}">
          <meta property="og:image" content="{PHOTO}first">
          <script type="application/ld+json">invalid</script>
          <script type="application/ld+json">
            {{"@type":"SocialMediaPosting","url":"{URL}","image":[null,{{"contentUrl":"{PHOTO}second"}}]}}
          </script>
          <article id="post"><a href="/author/status/42"><time>today</time></a>
            <div data-testid="tweetText">Body</div>
            <a href="/author/status/42/photo/1"><div data-testid="tweetPhoto"></div></a>
            <a href="/author/status/42/photo/2"><div data-testid="tweetPhoto"></div></a>
            <div data-testid="quoteTweet" data-href="/other/status/43">
              <a href="/other/status/43/photo/1"><div data-testid="tweetPhoto"></div></a>
            </div>
          </article>""")
        self.assertTrue(self.snapshot()["needsLoad"])
        self.page.evaluate("""() => {
          window.requestAnimationFrame = () => { throw Error("background frame"); };
          window.readWork = (photoSources = {}) => xShotReadPost(document.querySelector("#post"),
            {workPostId:"42", photoSources});
        }""")
        post = self.page.evaluate("readWork()")
        self.assertFalse(post["needsLoad"])
        self.assertEqual([img["src"] for img in post["images"]], [PHOTO + "first", PHOTO + "second"])
        self.assertTrue(post["quote"]["needsLoad"])
        for item in post["images"]:
            self.assertIn(item["src"], str(post["render"]["root"]))
        self.page.evaluate("""() => {
          document.querySelector("meta[property='og:url']").content = "/author/status/41";
          document.querySelectorAll("script[type]").forEach(el => el.remove());
        }""")
        self.assertTrue(self.page.evaluate("readWork().needsLoad"))
        self.assertTrue(self.page.evaluate("readWork({'photo/1':'https://outside.test/img'}).needsLoad"))
        post = self.page.evaluate("src => readWork({'photo/2':src+'b', 'photo/1':src+'a'})", PHOTO)
        self.assertFalse(post["needsLoad"])
        self.assertEqual([img["src"] for img in post["images"]], [PHOTO + "a", PHOTO + "b"])

    def test_expansion_can_mount_an_empty_replacement_for_a_known_slot(self):
        self.page.set_content(f"""<article id="post"><a href="/author/status/42"><time>today</time></a>
          <div data-testid="tweetText">Body</div>
          <button data-testid="tweetTextShowMore"
            onclick="document.querySelector('#pic').replaceChildren(); this.remove()">Show more</button>
          <a id="pic" href="/author/status/42/photo/1"><img src="{PHOTO}original"></a></article>""")
        post = self.page.locator("#post").evaluate("""el => xShotLoadPost(el,
          new AbortController().signal, {workPostId:"42"})""")
        self.assertFalse(post["needsLoad"])
        self.assertIn(PHOTO + "original", str(post["render"]["root"]))

    def test_transparent_placeholders_require_real_sources_in_both_slots(self):
        pixel = "data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7"
        self.page.set_content(f"""<article id="post"><a href="/author/status/42"><time>today</time></a>
          <div data-testid="tweetText">Text</div>
          <a href="/author/status/42/photo/1"><img src="{pixel}"></a>
          <a href="/author/status/42/photo/2"><img src="{pixel}"></a></article>""")
        pending = self.snapshot()
        self.assertTrue(pending["needsLoad"])
        self.assertEqual(pending["expectedPhotos"], 2)
        self.assertFalse(pending["images"])
        post = self.page.locator("#post").evaluate("""(el,src) => xShotReadPost(el,
          {workPostId:"42", photoSources:{"photo/1":src,"photo/2":src}})""", PHOTO + "same")
        self.assertFalse(post["needsLoad"])
        self.assertEqual([im["slot"] for im in post["images"]], ["photo/1", "photo/2"])
        self.assertEqual(str(post["render"]["root"]).count(PHOTO + "same"), 2)
        self.assertNotIn(pixel, str(post["render"]["root"]))

    def test_lazy_track_uses_declared_urls_without_scrolling_or_loading_a_work_tab(self):
        self.page.set_content(f"""<style>
          .gallery {{display:flex;width:120px;overflow-x:auto}}
          .gallery a {{flex:0 0 120px;height:60px}}
        </style><article id="post"><a href="/author/status/42"><time>today</time></a>
          <div class="gallery">
            <a href="/author/status/42/photo/1"><img loading="lazy" data-src="{PHOTO}a"></a>
            <a href="/author/status/42/photo/2"><div data-image-url="{PHOTO}b"></div></a>
            <a href="/author/status/42/photo/3"><img data-srcset="{PHOTO}small 1x, {PHOTO}c 2x"></a>
          </div></article>""")
        track = self.page.locator(".gallery")
        track.evaluate("el => el.scrollLeft = 80")
        before = self.page.content()
        post = self.snapshot()
        self.assertFalse(post["needsLoad"])
        self.assertEqual([im["src"] for im in post["images"]], [PHOTO + x for x in "abc"])
        for name in "abc":
            self.assertIn(PHOTO + name, str(post["render"]["root"]))
        self.assertEqual(track.evaluate("el => el.scrollLeft"), 80)
        self.assertEqual(self.page.content(), before)
        track.locator("div").evaluate("(el,url) => el.dataset.imageUrl=url", PHOTO + "a")
        repeated = self.snapshot()
        self.assertFalse(repeated["needsLoad"])
        self.assertEqual([im["src"] for im in repeated["images"]], [PHOTO + x for x in "aac"])
        for bad in ["https://outside.test/media/b", "https://pbs.twimg.com/profile_images/b"]:
            track.locator("div").evaluate("(el,url) => el.dataset.imageUrl=url", bad)
            self.assertTrue(self.snapshot()["needsLoad"])

    def test_loaded_photos_do_not_hide_an_unmounted_tail(self):
        self.page.set_content('''<style>
          .gallery {display:flex; width:120px; overflow-x:auto}
          .gallery > * {flex:0 0 120px; height:40px}
        </style><article id="post"><a href="/author/status/42"><time>today</time></a>
          <div class="gallery">
            <a href="/author/status/42/photo/1"></a>
            <a href="/author/status/42/photo/2"></a>
            <div></div>
          </div>
        </article>''')
        self.page.evaluate('''async () => {
          for (const [index, link] of [...document.querySelectorAll(".gallery a")].entries()) {
            const canvas = document.createElement("canvas");
            canvas.width = canvas.height = 20;
            const ctx = canvas.getContext("2d");
            ctx.fillStyle = index ? "blue" : "red";
            ctx.fillRect(0, 0, 20, 20);
            const image = document.createElement("img");
            image.src = canvas.toDataURL("image/png");
            link.append(image);
            await image.decode();
          }
        }''')
        self.assertEqual(self.page.locator(".gallery").evaluate("gallery => gallery.scrollWidth"), 360)
        post = self.snapshot()
        self.assertEqual(len(post["images"]), 2)
        self.assertTrue(post["needsLoad"])

    def test_batch_matches_individual_reads_and_releases_style_probes(self):
        self.page.set_content("""<style>article {width:360px; font:15px Arial}</style>
          <article><a href="/a/status/1"><time>1</time></a><div data-testid="tweetText">Post</div></article>
          <article><a href="/b/status/2"><time>2</time></a><div data-testid="tweetText"><b>Reply</b></div></article>""")
        result = self.page.evaluate("""() => {
          const articles = [...document.querySelectorAll("article")];
          const original = document.body.innerHTML;
          const individual = articles.map(a => xShotReadPost(a));
          const batch = xShotReadPosts(articles);
          articles[1].querySelectorAll = () => { throw Error("interrupted"); };
          let error;
          try { xShotReadPosts(articles); } catch (e) { error = e.message; }
          return [JSON.stringify(individual) === JSON.stringify(batch), error, original === document.body.innerHTML];
        }""")
        self.assertEqual(result, [True, "interrupted", True])

    def test_preaborted_signal_keeps_work_tab_unmodified(self):
        self.prepare_carousel(missing_last=False)
        self.snapshot()
        error = self.page.locator('#post').evaluate('''async (post) => {
          const controller = new AbortController();
          controller.abort();
          try { await xShotLoadPost(post, controller.signal); } catch (error) { return error.name; }
          return null;
        }''')
        self.assertEqual(error, 'AbortError')
        self.assertEqual(self.page.locator('.gallery').evaluate('(element) => element.scrollLeft'), 120)

    def test_captures_faithful_render_tree_styles_background_and_pseudos(self):
        self.page.set_content(f'''<style>
          body {{ background: rgb(21, 32, 43); margin: 0 }}
          article {{ width: 598px; color: rgb(247, 249, 249); display: flex; flex-direction: column }}
          .sep::before {{ content: "·"; color: rgb(139, 152, 165) }}
          .mention {{ color: rgb(29, 155, 240) }}
        </style><main><article id="post" data-testid="tweet">
          <a href="/author/status/42"><time>Dec 5</time></a>
          <div data-testid="tweetText">Hello <a class="mention" href="/user">@user</a><span class="sep"></span></div>
          <div data-testid="quoteTweet" role="link" data-href="/q/status/55">
            <div data-testid="tweetText">Quoted text</div>
          </div>
        </article></main>''')
        before = self.page.content()
        post = self.snapshot()
        self.assertEqual(self.page.content(), before)
        self.assertEqual(self.page.evaluate('xShotReadPostBackground(document.querySelector("#post"))'), 'rgb(21, 32, 43)')
        render = post.get('render')
        self.assertIsNotNone(render)
        self.assertEqual(render['width'], 598)
        self.assertEqual(render['background'], 'rgb(21, 32, 43)')
        self.assertTrue(any('rgb(29, 155, 240)' in s for s in render['styles']))
        self.assertEqual(len(render['pseudos']), 1)
        self.assertIn('"q":1', self.page.evaluate('(r) => JSON.stringify(r.root)', render))


if __name__ == '__main__':
    unittest.main()
