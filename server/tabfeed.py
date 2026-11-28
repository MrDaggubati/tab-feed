#!/usr/bin/env python3
"""tabfeed: archives tabs received from the browser extension and serves them as RSS.

Run:  python3 tabfeed.py --token SECRET            (listens on 127.0.0.1:8787)
      python3 tabfeed.py --host 0.0.0.0 --token SECRET   (reachable on your LAN)

Feeds:
  /feed.xml?token=SECRET            all archived tabs
  /feed/<section>.xml?token=SECRET  one tab group or theme
  /opml.xml?token=SECRET            OPML listing every section feed
"""
import argparse, hashlib, hmac, json, os, re, tempfile, threading, time
from email.utils import format_datetime
from datetime import datetime, timezone
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import urlparse, parse_qs, urlencode
from html import escape as html_escape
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


def save(items=None):
    d = os.path.dirname(os.path.abspath(STATE_PATH))
    fd, tmp = tempfile.mkstemp(dir=d)
    with os.fdopen(fd, "w", encoding="utf-8") as f:
        json.dump(ITEMS if items is None else items, f)
        f.flush()
        os.fsync(f.fileno())
    os.replace(tmp, STATE_PATH)


def apply_snapshot(tabs):
    """Merge received tabs into the archive without deleting absent URLs."""
    global ITEMS
    now = time.time()
    new = ITEMS.copy()
    for t in tabs:
        url = str(t.get("url", ""))
        if not url:
            continue
        old = new.get(url)
        new[url] = {
            "title": str(t.get("title") or url),
            "group": str(t.get("group") or ""),
            "category": str(t.get("category") or ""),
            "first_seen": old["first_seen"] if old else now,
            "read": old.get("read", False) if old else False,
        }
    save(new)
    ITEMS = new


def rfc822(ts):
    return format_datetime(datetime.fromtimestamp(ts, timezone.utc))


def build_feed(base, token_q, only_slug=None):
    with LOCK:
        rows = [(u, i) for u, i in ITEMS.items()
                if not i.get("read", False)
                and (only_slug is None or slug(section(i)) == only_slug)]
    rows.sort(key=lambda r: r[1]["first_seen"], reverse=True)
    title = "Unread tabs" if only_slug is None else f"Unread tabs: {only_slug}"
    if only_slug is not None and rows:
        title = f"Unread tabs: {section(rows[0][1])}"
    out = ['<?xml version="1.0" encoding="UTF-8"?>',
           '<rss version="2.0"><channel>',
           f"<title>{escape(title)}</title>",
           f"<link>{escape(base)}</link>",
           "<description>Unread reading queue of captured browser tabs</description>",
           f"<lastBuildDate>{rfc822(time.time())}</lastBuildDate>"]
    for url, i in rows:
        # Stable RSS item identifier, not a security operation.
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
             '<opml version="2.0"><head><title>Unread tabs</title></head><body>']
    for s in sections:
        u = f"{base}/feed/{slug(s)}.xml{token_q}"
        lines.append(f"<outline type=\"rss\" text={quoteattr(s)} title={quoteattr(s)} xmlUrl={quoteattr(u)}/>")
    lines.append("</body></opml>")
    return "\n".join(lines)


def mark_read(urls):
    """Persist read state before acknowledging; caller holds LOCK."""
    global ITEMS
    new = ITEMS.copy()
    count = 0
    for url in set(urls):
        if url in new and not new[url].get("read", False):
            new[url] = {**new[url], "read": True}
            count += 1
    if count:
        save(new)
        ITEMS = new
    return count


def build_queue(token_q):
    with LOCK:
        rows = [(url, item) for url, item in ITEMS.items()
                if not item.get("read", False)]
    groups = {}
    for url, item in sorted(rows, key=lambda row: row[1]["first_seen"], reverse=True):
        groups.setdefault(section(item), []).append((url, item))
    action = html_escape("/read" + token_q, quote=True)
    out = ["<!doctype html><html lang='en'><head><meta charset='utf-8'>",
           "<meta name='viewport' content='width=device-width, initial-scale=1'>",
           "<title>Tab Feed — Reading queue</title>",
           "<style>body{font:16px system-ui,sans-serif;max-width:76rem;margin:2rem auto;padding:0 1rem;color:#222;background:#fafafa}"
           "header{display:flex;align-items:baseline;gap:1rem;flex-wrap:wrap}"
           "section{background:white;border:1px solid #ddd;border-radius:10px;padding:1rem;margin:1rem 0}"
           "h2{font-size:1.15rem;margin:0} .group{display:flex;align-items:center;justify-content:space-between;gap:1rem}"
           "ul{list-style:none;padding:0;margin:.5rem 0 0}li{display:flex;align-items:center;justify-content:space-between;gap:1rem;padding:.7rem 0;border-top:1px solid #eee}"
           "li div{min-width:0;overflow-wrap:anywhere}small{display:block;color:#666}a{color:#18579c}"
           "button{font:inherit;font-size:.85rem;padding:.35rem .65rem;background:white;border:1px solid #bbb;border-radius:5px;cursor:pointer;white-space:nowrap}"
           "button:hover{background:#eef4fa}@media(prefers-color-scheme:dark){body{background:#181818;color:#eee}section,button{background:#242424;color:#eee;border-color:#555}li{border-color:#444}a{color:#9bc9ff}small{color:#bbb}button:hover{background:#333}}</style></head><body>",
           f"<header><h1>Tab Feed</h1><span>{len(rows)} unread · {len(groups)} groups</span></header>",
           "<p>Close captured browser tabs freely. Open links when ready; mark them as read to dismiss them.</p>",
           f"<p><a href='{html_escape('/queue' + token_q, quote=True)}'>Refresh</a> · "
           f"<a href='{html_escape('/feed.xml' + token_q, quote=True)}'>RSS</a> · "
           f"<a href='{html_escape('/opml.xml' + token_q, quote=True)}'>OPML</a></p>"]
    if not groups:
        out.append("<p>No unread tabs.</p>")
    for name in sorted(groups, key=str.casefold):
        entries = groups[name]
        out.append(f"<section><div class='group'><h2>{html_escape(name)} ({len(entries)})</h2>"
                   f"<form method='post' action='{action}'>")
        # Submit exactly the displayed entries, not future arrivals in this group.
        for url, _ in entries:
            out.append(f"<input type='hidden' name='url' value='{html_escape(url, quote=True)}'>")
        out.append("<button type='submit'>Mark group as read</button></form></div><ul>")
        for url, item in entries:
            safe_url = html_escape(url, quote=True)
            title = html_escape(item["title"])
            # Never render executable or browser-local URL schemes as links.
            try:
                parsed = urlparse(url)
                clickable = parsed.scheme in ("http", "https") and bool(parsed.hostname)
            except ValueError:
                clickable = False
            link = (f"<a href='{safe_url}' target='_blank' rel='noopener noreferrer'>{title}</a>"
                    if clickable else title)
            out.append(f"<li><div>{link}<small>{safe_url}</small></div>"
                       f"<form method='post' action='{action}'>"
                       f"<input type='hidden' name='url' value='{safe_url}'>"
                       "<button type='submit'>Mark as read</button></form></li>")
        out.append("</ul></section>")
    out.append("</body></html>")
    return "\n".join(out)


class Handler(BaseHTTPRequestHandler):
    server_version = "tabfeed/1.0"

    def _send(self, code, body, ctype="text/plain; charset=utf-8"):
        data = body.encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Cache-Control", "no-store")
        self.send_header("Referrer-Policy", "no-referrer")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Content-Security-Policy", "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'")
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
        if u.path == "/" and "token" not in qs:
            with LOCK:
                n = len(ITEMS)
            return self._send(200, f"tabfeed running, {n} tabs\n")
        if not self._authorized(qs):
            return self._send(403, "forbidden\n")
        token_q = "?" + urlencode({"token": TOKEN}) if TOKEN else ""
        if u.path in ("/", "/queue"):
            return self._send(200, build_queue(token_q), "text/html; charset=utf-8")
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
        if u.path not in ("/push", "/read"):
            return self._send(404, "not found\n")
        if not self._authorized(qs):
            return self._send(403, "forbidden\n")
        if u.path == "/read":
            return self._read(qs)
        try:
            n = int(self.headers.get("Content-Length", "0"))
            if n < 0 or n > 10_000_000:
                return self._send(413, "too large\n")
            payload = json.loads(self.rfile.read(n).decode("utf-8"))
            tabs = payload["tabs"]
            if not isinstance(tabs, list) or not all(isinstance(t, dict) for t in tabs):
                raise ValueError("tabs must be a list")
        except Exception as e:
            return self._send(400, f"bad request: {e}\n")
        try:
            with LOCK:
                apply_snapshot(tabs)
                count = len(ITEMS)
        except OSError:
            return self._send(500, "state persistence failed\n")
        self._send(200, json.dumps({"ok": True, "tabs": count}), "application/json")

    def _read(self, qs):
        # Reject cross-site form submissions, including tokenless loopback mode.
        if self.headers.get("Sec-Fetch-Site") == "cross-site":
            return self._send(403, "forbidden\n")
        origin = self.headers.get("Origin")
        if origin and origin != self._base():
            return self._send(403, "forbidden\n")
        try:
            n = int(self.headers.get("Content-Length", "0"))
            if n < 0 or n > 10_000_000:
                return self._send(413, "too large\n")
            if self.headers.get_content_type() != "application/x-www-form-urlencoded":
                return self._send(415, "expected form data\n")
            urls = parse_qs(self.rfile.read(n).decode("utf-8")).get("url", [])
            if not urls:
                return self._send(400, "missing url\n")
        except (ValueError, UnicodeError):
            return self._send(400, "bad request\n")
        try:
            with LOCK:
                mark_read(urls)
        except OSError:
            return self._send(500, "state persistence failed\n")
        self.send_response(303)
        self.send_header("Location", "/queue" + ("?" + urlencode({"token": TOKEN}) if TOKEN else ""))
        self.send_header("Cache-Control", "no-store")
        self.send_header("Referrer-Policy", "no-referrer")
        self.send_header("Content-Length", "0")
        self.end_headers()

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
