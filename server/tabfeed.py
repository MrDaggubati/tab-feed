#!/usr/bin/env python3
"""tabfeed: receives the open-tab list from the browser extension and serves it as RSS.

Run:  python3 tabfeed.py --token SECRET            (listens on 127.0.0.1:8787)
      python3 tabfeed.py --host 0.0.0.0 --token SECRET   (reachable on your LAN)

Feeds:
  /feed.xml?token=SECRET            all open tabs
  /feed/<section>.xml?token=SECRET  one tab group or theme
  /opml.xml?token=SECRET            OPML listing every section feed
"""
import argparse, hashlib, hmac, json, os, re, tempfile, threading, time
from email.utils import format_datetime
from datetime import datetime, timezone
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import urlparse, parse_qs
from xml.sax.saxutils import escape, quoteattr

LOCK = threading.Lock()
ITEMS = {}          # url -> {title, group, category, first_seen}
STATE_PATH = "tabfeed-state.json"
TOKEN = ""


def slug(s):
    return re.sub(r"[^a-z0-9]+", "-", s.lower()).strip("-") or "other"


def section(it):
    return it["group"] or it["category"] or "Other"


def load():
    global ITEMS
    try:
        with open(STATE_PATH, encoding="utf-8") as f:
            ITEMS = json.load(f)
    except (FileNotFoundError, ValueError):
        ITEMS = {}


def save():
    d = os.path.dirname(os.path.abspath(STATE_PATH))
    fd, tmp = tempfile.mkstemp(dir=d)
    with os.fdopen(fd, "w", encoding="utf-8") as f:
        json.dump(ITEMS, f)
    os.replace(tmp, STATE_PATH)


def apply_snapshot(tabs):
    """Replace the item set with the current tabs; keep first_seen for ones we know."""
    global ITEMS
    now = time.time()
    new = {}
    for t in tabs:
        url = str(t.get("url", ""))
        if not url:
            continue
        old = ITEMS.get(url)
        new[url] = {
            "title": str(t.get("title") or url),
            "group": str(t.get("group") or ""),
            "category": str(t.get("category") or ""),
            "first_seen": old["first_seen"] if old else now,
        }
    ITEMS = new
    save()


def rfc822(ts):
    return format_datetime(datetime.fromtimestamp(ts, timezone.utc))


def build_feed(base, token_q, only_slug=None):
    with LOCK:
        rows = [(u, i) for u, i in ITEMS.items()
                if only_slug is None or slug(section(i)) == only_slug]
    rows.sort(key=lambda r: r[1]["first_seen"], reverse=True)
    title = "Open tabs" if only_slug is None else f"Open tabs: {only_slug}"
    if only_slug is not None and rows:
        title = f"Open tabs: {section(rows[0][1])}"
    out = ['<?xml version="1.0" encoding="UTF-8"?>',
           '<rss version="2.0"><channel>',
           f"<title>{escape(title)}</title>",
           f"<link>{escape(base)}</link>",
           "<description>Tabs currently open in the browser</description>",
           f"<lastBuildDate>{rfc822(time.time())}</lastBuildDate>"]
    for url, i in rows:
        guid = hashlib.sha1(url.encode(), usedforsecurity=False).hexdigest()
        out.append("<item>")
        out.append(f"<title>{escape(i['title'])}</title>")
        out.append(f"<link>{escape(url)}</link>")
        out.append(f'<guid isPermaLink="false">{guid}</guid>')
        out.append(f"<pubDate>{rfc822(i['first_seen'])}</pubDate>")
        out.append(f"<category>{escape(section(i))}</category>")
        if i["group"] and i["category"]:
            out.append(f"<category>{escape(i['category'])}</category>")
        out.append(f"<description>{escape(section(i))}</description>")
        out.append("</item>")
    out.append("</channel></rss>")
    return "\n".join(out)


def build_opml(base, token_q):
    with LOCK:
        sections = sorted({section(i) for i in ITEMS.values()})
    lines = ['<?xml version="1.0" encoding="UTF-8"?>',
             '<opml version="2.0"><head><title>Open tabs</title></head><body>']
    for s in sections:
        u = f"{base}/feed/{slug(s)}.xml{token_q}"
        lines.append(f"<outline type=\"rss\" text={quoteattr(s)} title={quoteattr(s)} xmlUrl={quoteattr(u)}/>")
    lines.append("</body></opml>")
    return "\n".join(lines)


class Handler(BaseHTTPRequestHandler):
    server_version = "tabfeed/1.0"

    def _send(self, code, body, ctype="text/plain; charset=utf-8"):
        data = body.encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Cache-Control", "no-cache")
        self.end_headers()
        self.wfile.write(data)

    def _authorized(self, qs):
        if not TOKEN:
            return True
        got = (qs.get("token") or [""])[0]
        return hmac.compare_digest(got.encode(), TOKEN.encode())

    def _base(self):
        proto = self.headers.get("X-Forwarded-Proto", "http")
        return f"{proto}://{self.headers.get('Host', 'localhost')}"

    def do_OPTIONS(self):
        self.send_response(204)
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
        self.send_header("Access-Control-Allow-Headers", "Content-Type")
        self.end_headers()

    def do_GET(self):
        u = urlparse(self.path)
        qs = parse_qs(u.query)
        if u.path == "/":
            with LOCK:
                n = len(ITEMS)
            return self._send(200, f"tabfeed running, {n} tabs\n")
        if not self._authorized(qs):
            return self._send(403, "forbidden\n")
        token_q = f"?token={qs['token'][0]}" if TOKEN else ""
        base = self._base()
        if u.path == "/feed.xml":
            return self._send(200, build_feed(base, token_q), "application/rss+xml; charset=utf-8")
        m = re.fullmatch(r"/feed/([a-z0-9-]+)\.xml", u.path)
        if m:
            return self._send(200, build_feed(base, token_q, m.group(1)), "application/rss+xml; charset=utf-8")
        if u.path == "/opml.xml":
            return self._send(200, build_opml(base, token_q), "text/x-opml; charset=utf-8")
        self._send(404, "not found\n")

    def do_POST(self):
        u = urlparse(self.path)
        qs = parse_qs(u.query)
        if u.path != "/push":
            return self._send(404, "not found\n")
        if not self._authorized(qs):
            return self._send(403, "forbidden\n")
        try:
            n = int(self.headers.get("Content-Length", "0"))
            if n > 10_000_000:
                return self._send(413, "too large\n")
            payload = json.loads(self.rfile.read(n).decode("utf-8"))
            tabs = payload["tabs"]
            if not isinstance(tabs, list):
                raise ValueError("tabs must be a list")
        except Exception as e:
            return self._send(400, f"bad request: {e}\n")
        with LOCK:
            apply_snapshot(tabs)
            count = len(ITEMS)
        self._send(200, json.dumps({"ok": True, "tabs": count}), "application/json")

    def log_message(self, fmt, *args):
        pass


def main():
    global TOKEN, STATE_PATH
    p = argparse.ArgumentParser()
    p.add_argument("--host", default="127.0.0.1")
    p.add_argument("--port", type=int, default=8787)
    p.add_argument("--token", default=os.environ.get("TABFEED_TOKEN", ""))
    p.add_argument("--state", default="tabfeed-state.json")
    a = p.parse_args()
    TOKEN, STATE_PATH = a.token, a.state
    if a.host != "127.0.0.1" and not TOKEN:
        raise SystemExit("Refusing to listen beyond localhost without --token")
    load()
    print(f"tabfeed on http://{a.host}:{a.port}  ({len(ITEMS)} tabs loaded)")
    ThreadingHTTPServer((a.host, a.port), Handler).serve_forever()


if __name__ == "__main__":
    main()
