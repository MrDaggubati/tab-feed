import json, os, sys, tempfile, threading, unittest
import urllib.error, urllib.request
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

    def test_closed_tab_disappears(self):
        self.push([tab("One", "https://a.test/1"), tab("Two", "https://a.test/2")])
        self.push([tab("Two", "https://a.test/2")])
        feed = self.get("/feed.xml")
        self.assertNotIn("One", feed)
        self.assertIn("Two", feed)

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
