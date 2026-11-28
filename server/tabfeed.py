#!/usr/bin/env python3
"""tabfeed: archives tabs received from the browser extension and serves them as RSS.

Run:  python3 tabfeed.py --token SECRET            (listens on 127.0.0.1:8787)
      python3 tabfeed.py --host 0.0.0.0 --token SECRET   (reachable on your LAN)

Feeds:
  /feed.xml?token=SECRET            all archived tabs
  /feed/<section>.xml?token=SECRET  one tab group or theme
  /opml.xml?token=SECRET            OPML listing every section feed
"""
import argparse, base64, hashlib, hmac, json, os, re, secrets, tempfile, threading, time
from email.utils import format_datetime
from datetime import datetime, timezone
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import urlparse, parse_qs, urlencode
from html import escape as html_escape
from pathlib import Path
from xml.sax.saxutils import escape, quoteattr

LOCK = threading.Lock()
ITEMS = {}          # url -> {title, group, category, first_seen}
STATE_PATH = "tabfeed-state.json"
TOKEN = ""
CSRF_KEY = secrets.token_bytes(32)

def csrf_token():
    return hmac.new(CSRF_KEY, TOKEN.encode(), hashlib.sha256).hexdigest()

QUEUE_SCRIPT = """
const search = document.getElementById('search');
const groups = [...document.querySelectorAll('section')];
const groupFilter = document.getElementById('group-filter');
const sort = document.getElementById('sort-links');
const preferenceKey = 'tabfeed.group-display.v1';
let saved = {};
try { saved = JSON.parse(localStorage.getItem(preferenceKey) || '{}') || {}; } catch (_) {}
const modes = new Map(groups.map(group => [group, ['collapsed','normal','maximized'].includes(saved[group.dataset.name]) ? saved[group.dataset.name] : (groups.length > 8 ? 'collapsed' : 'normal')]));
function filtering() { return Boolean(search.value.trim() || groupFilter.value); }
function renderMode(group) {
  const mode = filtering() && modes.get(group) === 'collapsed' ? 'normal' : modes.get(group);
  group.classList.toggle('collapsed', mode === 'collapsed');
  group.classList.toggle('expanded', mode === 'maximized');
  const collapse = group.querySelector('.collapse-group');
  collapse.setAttribute('aria-expanded', String(mode !== 'collapsed'));
  collapse.querySelector('.chevron').textContent = mode === 'collapsed' ? '▸' : '▾';
  const expand = group.querySelector('.expand');
  expand.setAttribute('aria-pressed', String(mode === 'maximized'));
  expand.textContent = mode === 'maximized' ? 'Restore' : 'Maximize';
}
function saveModes() {
  try { localStorage.setItem(preferenceKey, JSON.stringify(Object.fromEntries(groups.map(group => [group.dataset.name, modes.get(group)])))); } catch (_) {}
}
function setAll(mode) {
  groups.forEach(group => { modes.set(group, mode); renderMode(group); });
  saveModes();
}
for (const group of groups) {
  const list = group.querySelector('ul');
  [...list.children].forEach((row, index) => { row.dataset.order = index; });
  group.querySelector('.collapse-group').addEventListener('click', () => {
    if (filtering()) return;
    modes.set(group, modes.get(group) === 'collapsed' ? 'normal' : 'collapsed');
    renderMode(group); saveModes();
  });
  group.querySelector('.expand').addEventListener('click', () => {
    modes.set(group, modes.get(group) === 'maximized' ? 'normal' : 'maximized');
    renderMode(group); saveModes();
  });
}
document.getElementById('collapse-all').addEventListener('click', () => setAll('collapsed'));
document.getElementById('expand-all').addEventListener('click', () => setAll('normal'));
function sortRows() {
  for (const group of groups) {
    const list = group.querySelector('ul');
    const rows = [...list.children];
    rows.sort((a,b) => sort.value === 'title'
      ? a.querySelector('.link-title').textContent.localeCompare(b.querySelector('.link-title').textContent)
      : Number(a.dataset.order) - Number(b.dataset.order));
    rows.forEach(row => list.appendChild(row));
    list.scrollTop = 0;
  }
}

function filter() {
  const terms = search.value.toLowerCase().trim().split(/\\s+/).filter(Boolean);
  let total = 0;
  for (const group of groups) {
    let count = 0;
    for (const row of group.querySelectorAll('li')) {
      row.hidden = (groupFilter.value !== '' && group.dataset.name !== groupFilter.value) || !terms.every(term => (row.querySelector('.link-title').textContent + ' ' + row.querySelector('small').textContent + ' ' + group.dataset.name).toLowerCase().includes(term));
      if (!row.hidden) count++;
    }
    group.hidden = count === 0;
    renderMode(group);
    group.querySelector('.collapse-group').disabled = filtering();
    group.querySelector('.visible-count').textContent = count + ' shown';
    total += count;
  }
  document.getElementById('collapse-all').disabled = filtering();
  document.getElementById('matches').textContent = total + ' matching links';
  document.getElementById('empty-search').hidden = total !== 0;
  document.querySelectorAll('form.bulk').forEach(form => {
    form.querySelector('button').disabled = terms.length > 0 || groupFilter.value !== '';
  });
}
search.addEventListener('input', filter);
groupFilter.addEventListener('change', filter);
sort.addEventListener('change', sortRows);
document.getElementById('clear-filters').addEventListener('click', () => {
  search.value = ''; groupFilter.value = ''; sort.value = 'recent'; sortRows(); filter(); search.focus();
});
document.addEventListener('keydown', event => {
  if (event.key === '/' && !event.ctrlKey && !event.metaKey && !event.altKey && !['INPUT','SELECT','TEXTAREA'].includes(event.target.tagName)) { event.preventDefault(); search.focus(); }
  if (event.key === 'Escape' && event.target === search) { search.value = ''; filter(); }
});
document.querySelectorAll('form.bulk').forEach(form => form.addEventListener('submit', event => {
  if (!confirm('Mark every link in this scope as read?')) event.preventDefault();
}));
filter();
"""
QUEUE_SCRIPT_HASH = base64.b64encode(hashlib.sha256(QUEUE_SCRIPT.encode()).digest()).decode()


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


def group_tone(name):
    """Stable visual accents; never interpret group names as CSS."""
    tones = ("violet", "blue", "teal", "amber", "rose", "slate")
    if name.casefold() == "other":
        return "slate"
    return tones[hashlib.sha256(name.casefold().encode()).digest()[0] % len(tones)]


def build_queue(token_q):
    with LOCK:
        rows = [(url, item) for url, item in ITEMS.items()
                if not item.get("read", False)]
    groups = {}
    for url, item in sorted(rows, key=lambda row: row[1]["first_seen"], reverse=True):
        groups.setdefault(section(item), []).append((url, item))
    action = html_escape("/read" + token_q, quote=True)
    csrf = f"<input type='hidden' name='csrf' value='{csrf_token()}'>"
    out = ["<!doctype html><html lang='en'><head><meta charset='utf-8'>",
           "<meta name='viewport' content='width=device-width, initial-scale=1'>",
           "<title>Tab Feed — Reading queue</title>",
           "<link rel='stylesheet' href='queue.css'></head><body>",
           f"<header><div class='toolbar'><h1>Tab Feed</h1><span>{len(rows)} unread · {len(groups)} groups</span>"
           f"<a href='{html_escape('/queue' + token_q, quote=True)}'>Refresh</a> "
           f"<a href='{html_escape('/feed.xml' + token_q, quote=True)}'>RSS</a> "
           f"<a href='{html_escape('/opml.xml' + token_q, quote=True)}'>OPML</a>"]
    if rows:
        out.append(f"<form class='bulk' method='post' action='{action}'>{csrf}")
        for url, _ in rows:
            out.append(f"<input type='hidden' name='url' value='{html_escape(url, quote=True)}'>")
        out.append("<button type='submit'>Mark all as read</button></form>")
    out.append("</div><div class='filters'><input id='search' type='search' placeholder='Search titles, URLs or groups… (/)' aria-label='Search links' autocomplete='off'>"
               "<select id='group-filter' aria-label='Filter by group'><option value=''>All groups</option>")
    for name in sorted(groups, key=str.casefold):
        out.append(f"<option value='{html_escape(name, quote=True)}'>{html_escape(name)}</option>")
    out.append("</select><select id='sort-links' aria-label='Sort links'><option value='recent'>Newest first</option><option value='title'>Title A–Z</option></select>"
               "<button id='clear-filters' type='button'>Reset filters</button><button id='collapse-all' type='button'>Collapse all</button><button id='expand-all' type='button'>Expand all</button></div>"
               "<div class='meta' id='matches' aria-live='polite'></div><div class='meta'>Bulk actions are disabled while filtering. Links focus an existing tab when the updated extension is enabled; otherwise they open in a new tab.</div></header><main>")
    for name in sorted(groups, key=str.casefold):
        entries = groups[name]
        out.append(f"<section data-name='{html_escape(name, quote=True)}' data-tone='{group_tone(name)}'><div class='group'><h2><button class='collapse-group' type='button' aria-expanded='true'><span class='chevron' aria-hidden='true'>▾</span> {html_escape(name)} ({len(entries)})</button></h2>"
                   f"<div class='group-tools'><span class='meta visible-count'></span><button type='button' class='expand' aria-pressed='false'>Maximize</button><form class='bulk' method='post' action='{action}'>{csrf}")
        for url, _ in entries:
            out.append(f"<input type='hidden' name='url' value='{html_escape(url, quote=True)}'>")
        out.append("<button type='submit'>Read group</button></form></div></div><ul tabindex='0' aria-label='Group links'>")
        for url, item in entries:
            safe_url = html_escape(url, quote=True)
            title = html_escape(item["title"])
            title_attr = html_escape(item["title"], quote=True)
            try:
                parsed = urlparse(url)
                clickable = parsed.scheme in ("http", "https") and bool(parsed.hostname)
            except ValueError:
                clickable = False
            link = (f"<a data-tabfeed-revisit href='{safe_url}' target='_blank' rel='noopener noreferrer'>{title}</a>"
                    if clickable else title)
            out.append(f"<li><div><span class='link-title' title='{title_attr}'>{link}</span><small title='{safe_url}'>{safe_url}</small></div>"
                       f"<form method='post' action='{action}'>{csrf}"
                       f"<input type='hidden' name='url' value='{safe_url}'>"
                       "<button type='submit' aria-label='Mark as read'>Read</button></form></li>")
        out.append("</ul></section>")
    out.append("</main><p id='empty-search' hidden>No matching links.</p>")
    if not groups:
        out.append("<p>No unread tabs.</p>")
    out.append(f"<script>{QUEUE_SCRIPT}</script></body></html>")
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
        self.send_header("Content-Security-Policy", f"default-src 'none'; script-src 'sha256-{QUEUE_SCRIPT_HASH}'; style-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'")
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
        if u.path == "/queue.css":
            # Public static asset contains no deployment data or credentials.
            return self._send(200, Path(__file__).with_name("queue.css").read_text(encoding="utf-8"), "text/css; charset=utf-8")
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
        # Referrer-Policy: no-referrer can produce Origin: null on form POSTs.
        # A session-independent, secret-derived form token verifies intent even
        # behind a reverse proxy without trusting forwarded origin headers.
        if self.headers.get("Sec-Fetch-Site") == "same-site":
            return self._send(403, "cross-origin read request\n")
        origin = self.headers.get("Origin")
        if origin and origin != "null" and origin != self._base() and self.headers.get("Sec-Fetch-Site") != "same-origin":
            return self._send(403, "cross-origin read request\n")
        try:
            n = int(self.headers.get("Content-Length", "0"))
            if n < 0 or n > 10_000_000:
                return self._send(413, "too large\n")
            if self.headers.get_content_type() != "application/x-www-form-urlencoded":
                return self._send(415, "expected form data\n")
            form = parse_qs(self.rfile.read(n).decode("utf-8"))
            provided = (form.get("csrf") or [""])[0]
            if not hmac.compare_digest(provided.encode(), csrf_token().encode()):
                return self._send(403, "invalid read form; refresh the queue and retry\n")
            urls = form.get("url", [])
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
