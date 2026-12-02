import json, os, sys, tempfile, threading, unittest
from unittest.mock import patch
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
        tabfeed.PROTECTED_GROUPS = set()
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
        for value in ("id='group-filter'", "id='group-options'", "id='groups-all'", "id='groups-none'", "type='checkbox' value='Research &amp; Notes' checked", "id='sort-links'", "id='clear-filters'",
                      "class='expand'", "aria-pressed='false'", "class='collapse-group'", "id='collapse-all'", "id='expand-all'", "href='queue.css'", "data-tone=", "value='Research &amp; Notes'", "class='link-title'", "data-tabfeed-revisit"):
            self.assertIn(value, body)

    def test_queue_stylesheet_is_local_and_public(self):
        with urllib.request.urlopen(self.base + "/queue.css") as response:
            self.assertEqual(response.headers.get_content_type(), "text/css")
            css = response.read().decode()
        for value in ("overflow-y:auto", "--group-height: 24rem", "prefers-color-scheme: dark", "--group-accent"):
            self.assertIn(value, css)
        self.assertNotIn(TOKEN, css)
        with urllib.request.urlopen(self.base + "/queue?token=" + TOKEN) as response:
            self.assertIn("style-src 'self'", response.headers["Content-Security-Policy"])
        self.assertEqual(tabfeed.group_tone("Other"), "slate")
        self.assertEqual(tabfeed.group_tone("Research"), tabfeed.group_tone("research"))

    def test_queue_branding_burn_controls_and_compact_layout(self):
        self.push([tab("One", "https://a.test/1", group="Research")])
        with urllib.request.urlopen(self.base + "/queue?token=" + TOKEN) as response:
            body = response.read().decode()
            self.assertIn("img-src 'self'", response.headers["Content-Security-Policy"])
            self.assertIn("noindex", response.headers["X-Robots-Tag"])
        for value in ("class='brand-logo'", "rel='icon'", "🔥 Burn group", "aria-label='Burn link'", "ResizeObserver", "gridRowEnd"):
            self.assertIn(value, body)
        with urllib.request.urlopen(self.base + "/tabfeed.svg") as response:
            self.assertEqual(response.headers.get_content_type(), "image/svg+xml")
            self.assertIn("<svg", response.read().decode())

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
        self.assertIn("🔥 Burn all", body)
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

    def move(self, urls, group=None, automatic=False, headers=None, csrf=None):
        data = {"url": urls, "csrf": tabfeed.csrf_token() if csrf is None else csrf}
        if automatic:
            data["automatic"] = "1"
        else:
            data["group"] = group
        req = urllib.request.Request(f"{self.base}/move?token={TOKEN}",
            data=urlencode(data, doseq=True).encode(),
            headers={"Accept": "application/json", **(headers or {})}, method="POST")
        with urllib.request.urlopen(req) as response:
            return json.load(response)

    def burn(self, urls, token=TOKEN, csrf=None, headers=None):
        req = urllib.request.Request(f"{self.base}/api/burn",
            data=json.dumps({"urls": urls, "csrf": tabfeed.csrf_token() if csrf is None else csrf}).encode(),
            headers={"Content-Type": "application/json", "X-TabFeed-Action": "burn",
                     "Authorization": "Bearer " + token, **(headers or {})}, method="POST")
        with urllib.request.urlopen(req) as response:
            return json.load(response)

    def test_self_capture_cleanup_and_other_origins_preserved(self):
        own = self.base + "/queue?token=" + TOKEN
        old_alias = "http://alias.test:8787/read?token=" + TOKEN
        old_token = self.base + "/read?token=previous-token"
        other = "https://unrelated.test/queue?token=unrelated"
        # Simulate the legacy state already stored before upgrading.
        with open(tabfeed.STATE_PATH, "w") as f:
            json.dump({u: {"title": "Legacy", "group": "", "category": "Other", "first_seen": 1}
                       for u in (own, old_alias, old_token, other)}, f)
        tabfeed.load()
        self.assertNotIn(own, tabfeed.ITEMS)
        self.assertNotIn(old_alias, tabfeed.ITEMS)
        self.get("/queue")  # authenticated request supplies the public origin
        self.assertNotIn(old_token, tabfeed.ITEMS)
        self.push([tab("Self", own), tab("Self alias", old_alias), tab("Old token", old_token),
                   tab("Blank", "about:blank"), tab("Unsafe", "javascript:alert(1)"), tab("Other", other)])
        self.assertEqual(list(tabfeed.ITEMS), [other])
        with open(tabfeed.STATE_PATH) as f:
            self.assertEqual(list(json.load(f)), [other])

    def test_manual_move_survives_sync_restart_and_can_reset(self):
        url = "https://a.test/movable"
        self.push([tab("Move me", url, group="Browser group")])
        self.assertEqual(self.move([url], "New research")["moved"], [url])
        self.assertEqual(tabfeed.ITEMS[url]["manual_group"], "New research")
        self.push([tab("Renamed", url, group="Changed browser group")])
        tabfeed.ITEMS = {}
        tabfeed.load()
        self.assertIn("New research (1)", self.get("/queue"))
        self.assertIn("Renamed", self.get("/feed/new-research.xml"))
        self.assertNotIn("Renamed", self.get("/feed/changed-browser-group.xml"))
        self.assertEqual(self.move([url], automatic=True)["moved"], [url])
        self.assertNotIn("manual_group", tabfeed.ITEMS[url])
        self.assertIn("Changed browser group (1)", self.get("/queue"))

    def test_move_rejects_bad_names_cross_site_and_csrf(self):
        url = "https://a.test/movable"
        self.push([tab("Move me", url, group="Original")])
        for group, headers, csrf, status in [("", {}, None, 400), ("a" * 121, {}, None, 400),
                ("New", {"Sec-Fetch-Site": "cross-site"}, None, 403), ("New", {}, "wrong", 403)]:
            with self.assertRaises(urllib.error.HTTPError) as cm:
                self.move([url], group, headers=headers, csrf=csrf)
            self.assertEqual(cm.exception.code, status)
        self.assertEqual(tabfeed.section(tabfeed.ITEMS[url]), "Original")
        self.burn([url])
        self.assertEqual(self.move([url], "New")["moved"], [])
        self.assertTrue(tabfeed.ITEMS[url]["read"])

    def test_burn_api_acknowledges_only_newly_read_links(self):
        a, b = "https://a.test/1", "https://a.test/2"
        self.push([tab("One", a), tab("Two", b)])
        self.assertEqual(self.burn([a, a, "https://a.test/unknown"]), {"ok": True, "burned": [a]})
        with open(tabfeed.STATE_PATH) as f:
            state = json.load(f)
        self.assertTrue(state[a]["read"])
        self.assertFalse(state[b]["read"])
        self.assertEqual(self.burn([a])["burned"], [])
        self.push([tab("One", a)])
        self.assertNotIn("One", self.get("/feed.xml"))
        self.assertIn("Two", self.get("/feed.xml"))

    def test_burn_api_rejects_missing_auth_and_failed_persistence(self):
        url = "https://a.test/1"
        self.push([tab("One", url)])
        for kwargs in [{"token": "wrong"}, {"csrf": "wrong"}, {"headers": {"X-TabFeed-Action": "other"}}]:
            with self.assertRaises(urllib.error.HTTPError) as cm:
                self.burn([url], **kwargs)
            self.assertEqual(cm.exception.code, 403)
        with patch.object(tabfeed, "save", side_effect=OSError("test write failure")):
            with self.assertRaises(urllib.error.HTTPError) as cm:
                self.burn([url])
            self.assertEqual(cm.exception.code, 500)
        self.assertFalse(tabfeed.ITEMS[url]["read"])
        req = urllib.request.Request(self.base + "/api/burn", method="OPTIONS",
                                     headers={"Origin": "https://evil.test"})
        with self.assertRaises(urllib.error.HTTPError) as cm:
            urllib.request.urlopen(req)
        self.assertEqual(cm.exception.code, 403)
        self.assertIsNone(cm.exception.headers.get("Access-Control-Allow-Origin"))

    def test_revision_changes_only_when_queue_state_changes(self):
        item = tab("One", "https://a.test/1", group="Research")
        before = json.loads(self.get("/revision"))["revision"]
        self.push([item])
        after = json.loads(self.get("/revision"))["revision"]
        self.assertNotEqual(before, after)
        self.assertIn("data-revision='" + after + "'", self.get("/queue"))
        self.push([item])
        self.assertEqual(json.loads(self.get("/revision"))["revision"], after)
        self.move([item["url"]], "New group")
        moved = json.loads(self.get("/revision"))["revision"]
        self.assertNotEqual(after, moved)
        self.burn([item["url"]])
        self.assertNotEqual(json.loads(self.get("/revision"))["revision"], moved)
        self.assertEqual(self.status("/revision"), 403)
        with urllib.request.urlopen(self.base + "/queue?token=" + TOKEN) as response:
            self.assertIsNone(response.headers.get("Access-Control-Allow-Origin"))
            self.assertIn("connect-src 'self'", response.headers["Content-Security-Policy"])

    def test_metadata_is_escaped_bounded_and_preserved_on_base_sync(self):
        icon = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a/lkAAAAASUVORK5CYII="
        url = "https://a.test/1"
        item = {**tab("One", url, group="Research"), "description": "Meta <script>alert(1)</script> & words", "favicon": icon}
        self.push([item])
        self.push([tab("One", url, group="Research")])
        body = self.get("/queue")
        self.assertIn("Meta &lt;script&gt;", body)
        self.assertNotIn("<script>alert(1)</script>", body)
        self.assertIn("src='" + icon + "'", body)
        self.assertIn("id='view-mode'", body)
        self.assertIn("class='move-link'", body)
        self.assertIn("class='drag-handle'", body)
        self.assertIn("tabfeed-burn-api", body)
        xml.dom.minidom.parseString(self.get("/feed.xml"))
        self.push([{**tab("Two", "https://b.test/1"), "description": "x" * 1500,
                    "favicon": "https://evil.test/icon.png"}])
        self.assertEqual(len(tabfeed.ITEMS["https://b.test/1"]["description"]), 1000)
        self.assertNotIn("favicon", tabfeed.ITEMS["https://b.test/1"])
        for invalid in ["data:image/svg+xml;base64,PHN2Zz4=", "data:image/png;base64,YQ==", "data:image/png;base64,A", "data:image/png;base64," + "A" * 22000]:
            self.assertEqual(tabfeed.safe_favicon(invalid), "")

    def test_rich_metadata_persists_and_is_escaped(self):
        url = "https://example.org/rich"
        self.push([{**tab("Rich", url), "author": "<writer>", "publisher": "Publisher", "keywords": "topic", "canonical": "https://example.org/canonical", "headings": "x" * 1500}])
        self.push([tab("Rich", url)])
        item = tabfeed.ITEMS[url]
        self.assertEqual(item["author"], "<writer>")
        self.assertEqual(len(item["headings"]), 1000)
        self.assertIn("Author: &lt;writer&gt;", self.get("/queue"))
        self.push([{**tab("Bad", "https://example.org/bad"), "canonical": "javascript:alert(1)"}])
        self.assertNotIn("canonical", tabfeed.ITEMS["https://example.org/bad"])

    def test_workspace_retention_acknowledgement_is_non_destructive(self):
        url = "https://example.org/article"
        self.push([tab("One", url, group="Research")])
        def retained(token=TOKEN):
            req = urllib.request.Request(self.base + "/api/retained", method="POST",
                data=json.dumps({"urls": [url, "https://unknown.test/"], "csrf": tabfeed.csrf_token()}).encode(),
                headers={"Content-Type": "application/json", "X-TabFeed-Action": "retain", "Authorization": "Bearer " + token})
            with urllib.request.urlopen(req) as response:
                return json.load(response)
        self.assertEqual(retained(), {"ok": True, "retained": [url]})
        self.assertIn("One", self.get("/queue"))
        self.assertIn("One", self.get("/feed.xml"))
        with self.assertRaises(urllib.error.HTTPError) as err:
            retained("wrong")
        self.assertEqual(err.exception.code, 403)
        self.burn([url])
        self.assertEqual(retained()["retained"], [])

    def test_recurring_patterns_preserve_links(self):
        urls = [f"https://example.org/runs/{i}" for i in range(3)]
        self.push([tab(str(i), u, group="Runs") for i, u in enumerate(urls)])
        body = self.get("/queue")
        self.assertEqual(body.count("data-pattern='https://example.org/runs/*'"), 3)
        self.assertEqual(self.get("/feed.xml").count("<item>"), 3)
        self.assertNotEqual(tabfeed.recurring_signature(urls[0]), tabfeed.recurring_signature("https://other.org/runs/0"))
        self.assertEqual(tabfeed.recurring_signature("https://example.org/docs/start"), "")

    def test_protection_survives_reload_and_bulk_single_is_blocked(self):
        a, b = "https://example.org/a", "https://example.org/b"
        self.push([tab("A", a, group="Core"), tab("B", b, group="Other")])
        req = urllib.request.Request(self.base + "/protect?token=" + TOKEN, method="POST",
            data=urlencode({"group":"Core", "protected":"1", "csrf":tabfeed.csrf_token()}).encode())
        urllib.request.urlopen(req).close()
        tabfeed.load()
        self.assertIn("Core", tabfeed.PROTECTED_GROUPS)
        def bulk(urls):
            req = urllib.request.Request(self.base + "/api/burn", method="POST",
                headers={"Authorization":"Bearer " + TOKEN, "X-TabFeed-Action":"burn", "Content-Type":"application/json"},
                data=json.dumps({"urls":urls,"csrf":tabfeed.csrf_token(),"scope":"bulk"}).encode())
            return json.load(urllib.request.urlopen(req))["burned"]
        self.assertEqual(bulk([a]), [])
        self.assertEqual(bulk([a,b]), [b])
        self.assertEqual(self.burn([a])["burned"], [])
        self.assertIn(a, tabfeed.ITEMS)
        self.assertFalse(tabfeed.ITEMS[a].get("read", False))

    def test_queue_guide_explains_browser_state_and_actions(self):
        self.push([tab("One", "https://example.org/article")])
        body = self.get("/queue")
        for value in ("class='queue-guide meta'", "Browser state", "Link actions",
                      "data-state='open'", "data-state='closed'", "📌 Pinned",
                      "matching unpinned tab is open", "Close and Ungroup keep links",
                      "Bulk Burn is off during filtering"):
            self.assertIn(value, body)

    def test_workspace_markup(self):
        self.push([tab("One", "https://example.org/article")])
        body = self.get("/queue")
        self.assertIn("<h3 class='lifecycle-hero'>Capture → Close → Search → Organize → Revisit → 🔥 Burn</h3>", body)
        for action in ("close", "ungroup", "close-group", "ungroup-group"):
            self.assertIn("data-workspace='" + action + "'", body)
        self.assertIn("tabfeed-workspace-api", body)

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
