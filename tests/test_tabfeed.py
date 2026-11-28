import json, os, sys, tempfile, threading, unittest
import urllib.error, urllib.request
from urllib.parse import urlencode
import xml.dom.minidom
from http.server import ThreadingHTTPServer

sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "server"))
sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
import tabfeed  # noqa: E402

TOKEN = "t0ken"


def tab(title, url, group="", category="Other"):
    return {"title": title, "url": url, "group": group, "category": category}


class ServerTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        tabfeed.TOKEN = TOKEN
        tabfeed.STATE_PATH = os.path.join(self.tmp.name, "state.json")
        tabfeed.ITEMS = {}
        self.srv = ThreadingHTTPServer(("127.0.0.1", 0), tabfeed.Handler)
        self.base = f"http://127.0.0.1:{self.srv.server_address[1]}"
        threading.Thread(target=self.srv.serve_forever, daemon=True).start()

    def tearDown(self):
        self.srv.shutdown()
        self.srv.server_close()
        self.tmp.cleanup()

    def push(self, tabs, token=TOKEN, raw=None):
        body = raw if raw is not None else json.dumps({"tabs": tabs})
        req = urllib.request.Request(
            f"{self.base}/push?token={token}", data=body.encode(), method="POST",
            headers={"Content-Type": "text/plain"})
        return urllib.request.urlopen(req)

    def get(self, path, token=TOKEN):
        sep = "&" if "?" in path else "?"
        url = f"{self.base}{path}" + (f"{sep}token={token}" if token is not None else "")
        return urllib.request.urlopen(url).read().decode()

    def status(self, path, token=None):
        try:
            self.get(path, token)
            return 200
        except urllib.error.HTTPError as e:
            return e.code

    def test_push_then_feed(self):
        self.push([tab("One", "https://a.test/1"), tab("Two", "https://a.test/2")])
        feed = self.get("/feed.xml")
        self.assertEqual(feed.count("<item>"), 2)
        xml.dom.minidom.parseString(feed)

    def test_closed_tab_is_retained(self):
        self.push([tab("One", "https://a.test/1"), tab("Two", "https://a.test/2")])
        self.push([tab("Two", "https://a.test/2")])
        feed = self.get("/feed.xml")
        self.assertIn("One", feed)
        self.assertIn("Two", feed)

    def test_empty_snapshot_preserves_archive(self):
        self.push([tab("One", "https://a.test/1")])
        self.push([])
        self.assertIn("One", self.get("/feed.xml"))

    def test_archive_survives_disjoint_snapshots_and_restart(self):
        self.push([tab("One", "https://a.test/1", group="Research")])
        self.push([tab("Two", "https://a.test/2", category="Video")])
        tabfeed.ITEMS = {}
        tabfeed.load()
        self.assertEqual(self.get("/feed.xml").count("<item>"), 2)
        self.assertIn("One", self.get("/feed/research.xml"))
        self.assertIn("feed/research.xml", self.get("/opml.xml"))

    def test_first_seen_is_kept_across_pushes(self):
        self.push([tab("One", "https://a.test/1")])
        first = tabfeed.ITEMS["https://a.test/1"]["first_seen"]
        self.push([tab("One (renamed)", "https://a.test/1"), tab("Two", "https://a.test/2")])
        self.assertEqual(tabfeed.ITEMS["https://a.test/1"]["first_seen"], first)
        self.assertEqual(tabfeed.ITEMS["https://a.test/1"]["title"], "One (renamed)")

    def test_duplicate_urls_are_collapsed(self):
        self.push([tab("One", "https://a.test/1"), tab("One again", "https://a.test/1")])
        self.assertEqual(self.get("/feed.xml").count("<item>"), 1)

    def test_token_required(self):
        self.assertEqual(self.status("/feed.xml", token=None), 403)
        self.assertEqual(self.status("/feed.xml", token="wrong"), 403)
        with self.assertRaises(urllib.error.HTTPError) as cm:
            self.push([], token="wrong")
        self.assertEqual(cm.exception.code, 403)

    def test_status_page_needs_no_token_and_lists_nothing(self):
        self.push([tab("Secret title", "https://a.test/1")])
        body = self.get("/", token=None)
        self.assertIn("1 tabs", body)
        self.assertNotIn("Secret", body)

    def test_per_section_feed_uses_group_then_category(self):
        self.push([tab("In group", "https://a.test/1", group="Research", category="Docs"),
                   tab("Loose", "https://a.test/2", category="Video")])
        research = self.get("/feed/research.xml")
        self.assertIn("In group", research)
        self.assertNotIn("Loose", research)
        self.assertIn("Loose", self.get("/feed/video.xml"))

    def test_opml_lists_sections(self):
        self.push([tab("A", "https://a.test/1", group="Research"),
                   tab("B", "https://a.test/2", category="Video")])
        opml = self.get("/opml.xml")
        xml.dom.minidom.parseString(opml)
        self.assertIn("feed/research.xml", opml)
        self.assertIn("feed/video.xml", opml)
        self.assertIn(f"token={TOKEN}", opml)

    def test_xml_special_characters_are_escaped(self):
        self.push([tab("A & B <script>", "https://a.test/?x=1&y=2", group="R&D")])
        xml.dom.minidom.parseString(self.get("/feed.xml"))

    def test_bad_payloads_are_rejected(self):
        for raw in ["not json", "{}", '{"tabs": "nope"}']:
            with self.assertRaises(urllib.error.HTTPError) as cm:
                self.push([], raw=raw)
            self.assertEqual(cm.exception.code, 400, raw)

    def test_state_survives_restart(self):
        self.push([tab("One", "https://a.test/1")])
        tabfeed.ITEMS = {}
        tabfeed.load()
        self.assertIn("https://a.test/1", tabfeed.ITEMS)

    def test_cors_header_present(self):
        resp = urllib.request.urlopen(f"{self.base}/feed.xml?token={TOKEN}")
        self.assertEqual(resp.headers["Access-Control-Allow-Origin"], "*")

    def mark_read(self, urls, token=TOKEN, headers=None, csrf=None):
        req = urllib.request.Request(
            f"{self.base}/read?token={token}",
            data=urlencode({"url": urls, "csrf": tabfeed.csrf_token() if csrf is None else csrf}, doseq=True).encode(),
            headers=headers or {}, method="POST")
        with urllib.request.urlopen(req) as response:
            return response.read().decode()

    def test_queue_requires_token_and_groups_links(self):
        self.push([tab("One", "https://a.test/1", group="Research"),
                   tab("Two", "https://a.test/2", category="Video")])
        self.assertEqual(self.status("/queue"), 403)
        body = self.get("/queue")
        for value in ("Research (1)", "Video (1)", "One", "Two", "2 unread"):
            self.assertIn(value, body)
        self.assertEqual(self.get("/"), body)

    def test_queue_layout_controls_and_escaped_group_filter(self):
        self.push([tab("A long title", "https://a.test/1", group="Research & Notes")])
        body = self.get("/queue")
        for value in ("id='group-filter'", "id='sort-links'", "id='clear-filters'",
                      "class='expand'", "aria-pressed='false'", "class='collapse-group'", "id='collapse-all'", "id='expand-all'", "href='queue.css'", "data-tone=", "value='Research &amp; Notes'", "class='link-title'", "data-tabfeed-revisit"):
            self.assertIn(value, body)

    def test_queue_stylesheet_is_local_and_public(self):
        with urllib.request.urlopen(self.base + "/queue.css") as response:
            self.assertEqual(response.headers.get_content_type(), "text/css")
            css = response.read().decode()
        for value in ("overflow-y:auto", "height: 24rem", "prefers-color-scheme: dark", "--group-accent"):
            self.assertIn(value, css)
        self.assertNotIn(TOKEN, css)
        with urllib.request.urlopen(self.base + "/queue?token=" + TOKEN) as response:
            self.assertIn("style-src 'self'", response.headers["Content-Security-Policy"])
        self.assertEqual(tabfeed.group_tone("Other"), "slate")
        self.assertEqual(tabfeed.group_tone("Research"), tabfeed.group_tone("research"))

    def test_read_survives_resync_and_reload(self):
        url = "https://a.test/1"
        self.push([tab("One", url, group="Research")])
        self.push([])
        self.assertIn("One", self.get("/queue"))
        self.assertIn("No unread tabs", self.mark_read([url]))
        self.push([tab("One renamed", url)])
        tabfeed.ITEMS = {}
        tabfeed.load()
        self.assertTrue(tabfeed.ITEMS[url]["read"])
        self.assertNotIn("One renamed", self.get("/queue"))
        self.assertEqual(self.get("/feed.xml").count("<item>"), 0)
        self.assertEqual(self.get("/feed/research.xml").count("<item>"), 0)

    def test_group_read_only_dismisses_selected_urls(self):
        urls = [f"https://a.test/{n}" for n in range(3)]
        self.push([tab("First", urls[0], group="Research"),
                   tab("Second", urls[1], group="Research"),
                   tab("Later", urls[2], group="Research")])
        body = self.mark_read(urls[:2])
        self.assertIn("Later", body)
        self.assertNotIn("First", body)
        self.assertEqual(self.get("/feed/research.xml").count("<item>"), 1)

    def test_read_requires_token_and_rejects_cross_site(self):
        url = "https://a.test/1"
        self.push([tab("One", url)])
        for token, headers in [("wrong", {}), (TOKEN, {"Origin": "https://evil.test"})]:
            with self.assertRaises(urllib.error.HTTPError) as cm:
                self.mark_read([url], token, headers)
            self.assertEqual(cm.exception.code, 403)
        self.assertIn("One", self.get("/queue"))

    def test_queue_escapes_titles_and_rejects_executable_links(self):
        self.push([tab("<script>alert(1)</script>", "javascript:alert(1)", group="<img>"),
                   tab("Safe", "https://a.test/?x=1&y=2")])
        body = self.get("/queue")
        self.assertNotIn("<script>alert(1)</script>", body)
        self.assertNotIn("<img>", body)
        self.assertNotIn("href='javascript:", body)
        self.assertIn("https://a.test/?x=1&amp;y=2", body)

    def test_browser_null_origin_read_and_bulk(self):
        urls = [f"https://a.test/{n}" for n in range(3)]
        self.push([tab(str(n), url, group="Research") for n, url in enumerate(urls)])
        body = self.get("/queue")
        self.assertIn("Mark all as read", body)
        self.assertIn("id='search'", body)
        self.assertIn(tabfeed.csrf_token(), body)
        self.mark_read(urls[:2], headers={"Origin": "null", "Sec-Fetch-Site": "same-origin"})
        self.assertEqual(self.get("/feed.xml").count("<item>"), 1)
        self.mark_read(urls[2:], headers={"Origin": "https://proxy.test", "Sec-Fetch-Site": "same-origin"})
        self.assertEqual(self.get("/feed.xml").count("<item>"), 0)

    def test_missing_csrf_and_cross_site_rejected(self):
        url = "https://a.test/1"
        self.push([tab("One", url)])
        for csrf, headers in [("", {"Origin": "null"}), ("wrong", {}), (None, {"Sec-Fetch-Site": "cross-site"})]:
            with self.assertRaises(urllib.error.HTTPError) as cm:
                self.mark_read([url], headers=headers, csrf=csrf)
            self.assertEqual(cm.exception.code, 403)
        self.assertIn("One", self.get("/queue"))

    def test_legacy_state_defaults_to_unread(self):
        with open(tabfeed.STATE_PATH, "w") as f:
            json.dump({"https://a.test/1": {"title": "Legacy", "group": "", "category": "Other", "first_seen": 1}}, f)
        tabfeed.load()
        self.assertIn("Legacy", self.get("/queue"))
        self.assertIn("Legacy", self.get("/feed.xml"))

    def test_refuses_non_local_listen_without_token(self):
        old = sys.argv
        sys.argv = ["tabfeed.py", "--host", "0.0.0.0"]
        os.environ.pop("TABFEED_TOKEN", None)
        try:
            with self.assertRaises(SystemExit):
                tabfeed.main()
        finally:
            sys.argv = old


if __name__ == "__main__":
    unittest.main()
