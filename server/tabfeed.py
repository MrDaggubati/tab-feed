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
RSS_DISABLED = set()
PROTECTED_GROUPS = set()  # exact effective queue group names
STATE_PATH = "tabfeed-state.json"
TOKEN = ""
CSRF_KEY = secrets.token_bytes(32)
STATE_REVISION = secrets.token_hex(12)

def csrf_token():
    return hmac.new(CSRF_KEY, TOKEN.encode(), hashlib.sha256).hexdigest()

# Keep the queue script in a separate source file; the response uses a CSP hash.
QUEUE_SCRIPT = Path(__file__).with_name("queue.js").read_text(encoding="utf-8")
QUEUE_SCRIPT_HASH = base64.b64encode(hashlib.sha256(QUEUE_SCRIPT.encode()).digest()).decode()


def slug(s):
    return re.sub(r"[^a-z0-9]+", "-", s.lower()).strip("-") or "other"


def section(it):
    return it.get("manual_group") or it.get("group") or it.get("category") or "Other"


def web_url(value):
    """Accept only browser-navigable HTTP(S) URLs without embedded credentials."""
    if not isinstance(value, str) or not value or len(value) > 16384 or any(
            ord(c) < 32 or ord(c) == 127 or 0xD800 <= ord(c) <= 0xDFFF for c in value):
        return None
    try:
        parsed = urlparse(value)
        if parsed.scheme in ("http", "https") and parsed.hostname and not parsed.username and not parsed.password:
            # Accessing port also validates it.
            _ = parsed.port
            return parsed
    except ValueError:
        pass
    return None


def origin(parsed):
    return parsed.scheme, parsed.hostname, parsed.port or (443 if parsed.scheme == "https" else 80)


def is_self_url(url, base=None):
    """Remove Tab Feed endpoints, including credential-bearing URLs on old aliases."""
    parsed = web_url(url)
    if parsed is None:
        return False
    reserved = parsed.path in ("", "/", "/queue", "/read", "/push", "/move", "/revision",
                               "/api/burn", "/api/retained", "/bulk-read", "/protect", "/rename-group", "/add-url", "/rss-policy", "/feed.xml", "/opml.xml", "/queue.css",
                               "/tabfeed.svg", "/favicon.ico") or bool(re.fullmatch(r"/feed/[a-z0-9-]+\.xml", parsed.path))
    if not reserved:
        return False
    server = web_url(base)
    if server is not None and origin(parsed) == origin(server):
        return True
    if TOKEN:
        return any(hmac.compare_digest(value.encode(), TOKEN.encode())
                   for value in parse_qs(parsed.query).get("token", []))
    return False


def load():
    global ITEMS, STATE_REVISION, PROTECTED_GROUPS, RSS_DISABLED
    try:
        with open(STATE_PATH, encoding="utf-8") as f:
            ITEMS = json.load(f)
    except (FileNotFoundError, ValueError):
        ITEMS = {}
    try:
        with open(STATE_PATH + ".protected.json", encoding="utf-8") as f:
            names = json.load(f)
        if not isinstance(names, list) or not all(isinstance(name, str) for name in names):
            raise ValueError("Invalid protected groups state")
        PROTECTED_GROUPS = set(names)
    except FileNotFoundError:
        PROTECTED_GROUPS = set()
    STATE_REVISION = secrets.token_hex(12)
    try:
        with open(STATE_PATH + '.rss.json', encoding='utf-8') as f:
            RSS_DISABLED = set(json.load(f))
    except FileNotFoundError:
        RSS_DISABLED = set()
    # The configured token identifies legacy self-captured links even before
    # the first HTTP request supplies the public origin.
    purge_self_links()


def save(items=None, path=None):
    global STATE_REVISION
    path = STATE_PATH if path is None else path
    d = os.path.dirname(os.path.abspath(path))
    fd, tmp = tempfile.mkstemp(dir=d)
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as f:
            json.dump(ITEMS if items is None else items, f)
            f.flush()
            os.fsync(f.fileno())
        os.replace(tmp, path)
    finally:
        if os.path.exists(tmp):
            os.unlink(tmp)
    STATE_REVISION = secrets.token_hex(12)


def commit_items(new):
    """Commit before publishing changed state or acknowledging an operation."""
    global ITEMS
    if new != ITEMS:
        save(new)
        ITEMS = new


def purge_self_links(base=None):
    commit_items({url: item for url, item in ITEMS.items() if not is_self_url(url, base)})


def clean_text(value, limit):
    if not isinstance(value, str):
        return ""
    # Keep text valid for both UTF-8 HTML and XML 1.0 feeds.
    return re.sub(r"[\x00-\x08\x0b\x0c\x0e-\x1f\ud800-\udfff\ufffe\uffff]", "", value).strip()[:limit]


def safe_favicon(value, max_bytes=16384):
    """Accept small, embedded raster icons only. Never fetch remote images on the server."""
    if not isinstance(value, str) or len(value) > ((max_bytes+2)//3)*4+100:
        return ""
    match = re.fullmatch(r"data:image/(png|jpeg|gif|webp|x-icon|vnd\.microsoft\.icon);base64,([A-Za-z0-9+/]+={0,2})", value)
    if not match:
        return ""
    try:
        data = base64.b64decode(match[2], validate=True)
    except ValueError:
        return ""
    if not data or len(data) > max_bytes:
        return ""
    signatures = {"png": (b"\x89PNG\r\n\x1a\n",), "jpeg": (b"\xff\xd8\xff",),
                  "gif": (b"GIF87a", b"GIF89a"), "x-icon": (b"\x00\x00\x01\x00",),
                  "vnd.microsoft.icon": (b"\x00\x00\x01\x00",)}
    valid = (data.startswith(b"RIFF") and data[8:12] == b"WEBP") if match[1] == "webp" else data.startswith(signatures[match[1]])
    return value if valid else ""


def apply_snapshot(tabs, base=None):
    """Merge received tabs without deleting absent URLs or overriding manual groups."""
    now = time.time()
    new = {url: item for url, item in ITEMS.items() if not is_self_url(url, base)}
    for t in tabs:
        url = t.get("url", "")
        if web_url(url) is None or is_self_url(url, base):
            continue
        old = new.get(url, {})
        item = {
            "title": clean_text(t.get("title"), 4096) or url,
            "group": clean_text(t.get("group"), 256),
            "category": clean_text(t.get("category"), 256),
            "first_seen": old.get("first_seen", now),
            "read": old.get("read", False),
        }
        if old.get("manual_group"):
            item["manual_group"] = old["manual_group"]
        for field, limit in {"description": 1000, "preview_url": 2048, "canonical": 2048, "author": 300,
                             "publisher": 300, "content_type": 120, "published": 80,
                             "modified": 80, "keywords": 1000, "headings": 1000,
                             "language": 40}.items():
            value = clean_text(t.get(field), limit)
            if field in ("canonical", "preview_url") and web_url(value) is None:
                value = ""
            value = value or clean_text(old.get(field), limit)
            if value and (field not in ("canonical", "preview_url") or web_url(value) is not None):
                item[field] = value
        favicon = safe_favicon(t.get("favicon")) or safe_favicon(old.get("favicon"))
        if favicon:
            item["favicon"] = favicon
        preview = safe_favicon(t.get("preview"), 65536) or safe_favicon(old.get("preview"), 65536)
        if preview:
            item["preview"] = preview
        new[url] = item
    commit_items(new)


def rfc822(ts):
    return format_datetime(datetime.fromtimestamp(ts, timezone.utc))


def build_feed(base, token_q, only_slug=None):
    with LOCK:
        rows = [(u, i) for u, i in ITEMS.items()
                if not i.get("read", False) and section(i) not in RSS_DISABLED
                and (only_slug is not None or '@aggregate' not in RSS_DISABLED)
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
        out.append(f"<description>{escape(html_escape(i.get('description') or section(i)))}</description>")
        out.append("</item>")
    out.append("</channel></rss>")
    return "\n".join(out)


def build_opml(base, token_q):
    with LOCK:
        sections = sorted({section(i) for i in ITEMS.values() if not i.get("read", False) and section(i) not in RSS_DISABLED})
    lines = ['<?xml version="1.0" encoding="UTF-8"?>',
             '<opml version="2.0"><head><title>Unread tabs</title></head><body>']
    for s in sections:
        u = f"{base}/feed/{slug(s)}.xml{token_q}"
        lines.append(f"<outline type=\"rss\" text={quoteattr(s)} title={quoteattr(s)} xmlUrl={quoteattr(u)}/>")
    lines.append("</body></opml>")
    return "\n".join(lines)


def recurring_signature(url):
    """Group variable numeric/UUID path segments; never merge or remove URLs."""
    parsed = web_url(url)
    if not parsed:
        return ""
    parts = parsed.path.split("/")
    changed = False
    for index, part in enumerate(parts):
        if re.fullmatch(r"[0-9]+|[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}", part):
            parts[index] = "*"
            changed = True
        else:
            parts[index] = part.replace("*", "%2A")
    if not changed:
        return ""
    return parsed.scheme + "://" + parsed.netloc + "/".join(parts) + ("?" + parsed.query if parsed.query else "") + ("#" + parsed.fragment if parsed.fragment else "")


def set_group_protection(name, protected):
    """Persist before publishing; caller holds LOCK."""
    global PROTECTED_GROUPS
    new = PROTECTED_GROUPS | {name} if protected else PROTECTED_GROUPS - {name}
    if new != PROTECTED_GROUPS:
        save(sorted(new), path=STATE_PATH + ".protected.json")
        PROTECTED_GROUPS = new
    return name in PROTECTED_GROUPS


def mark_read(urls, bulk=False, group=None):
    """Persist read state and return exactly the URLs newly burned; caller holds LOCK."""
    new = ITEMS.copy()
    burned = []
    for url in dict.fromkeys(urls):
        if url in new and (section(new[url]) in PROTECTED_GROUPS or new[url].get("protected") or
                                    (bulk and group is not None and section(new[url]) != group)):
            continue
        if url in new and not new[url].get("read", False):
            new[url] = {**new[url], "read": True}
            burned.append(url)
    commit_items(new)
    return burned


def move_links(urls, group):
    """Apply a manual grouping override, or clear it for automatic grouping."""
    new = ITEMS.copy()
    moved = []
    for url in dict.fromkeys(urls):
        if url not in new or new[url].get("read", False):
            continue
        item = new[url].copy()
        if group is None:
            item.pop("manual_group", None)
        else:
            item["manual_group"] = group
        if item != new[url]:
            new[url] = item
            moved.append(url)
    commit_items(new)
    return moved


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
        revision = STATE_REVISION
        protected = PROTECTED_GROUPS.copy()
    groups = {}
    for url, item in sorted(rows, key=lambda row: row[1]["first_seen"], reverse=True):
        groups.setdefault(section(item), []).append((url, item))
    action = html_escape("/read" + token_q, quote=True)
    bulk_action = html_escape("/bulk-read" + token_q, quote=True)
    protect_action = html_escape("/protect" + token_q, quote=True)
    csrf = f"<input type='hidden' name='csrf' value='{csrf_token()}'>"
    out = ["<!doctype html><html lang='en'><head><meta charset='utf-8'>",
           "<meta name='viewport' content='width=device-width, initial-scale=1'>",
           "<title>Tab Feed — Reading queue</title>",
           "<meta name='robots' content='noindex,nofollow,noarchive'>",
           f"<meta name='tabfeed-csrf' content='{csrf_token()}'>",
           "<meta name='tabfeed-burn-api' content='1'>",
           "<meta name='tabfeed-workspace-api' content='1'>",
           "<link rel='icon' type='image/svg+xml' href='tabfeed.svg'>",
           "<link rel='stylesheet' href='queue.css'></head><body>",
           f"<header><div class='toolbar'><h1><img class='brand-logo' src='tabfeed.svg' alt='' width='32' height='32'>Tab Feed</h1><span id='queue-count'>{len(rows)} unread · {len(groups)} groups</span>"
           f"<a href='{html_escape('/queue' + token_q, quote=True)}'>Refresh</a> "
           f"<a href='{html_escape('/feed.xml' + token_q, quote=True)}'>RSS</a> "
           f"<a href='{html_escape('/opml.xml' + token_q, quote=True)}'>OPML</a>"]
    eligible = [(url, item) for url, item in rows if section(item) not in protected and not item.get("protected")]
    hidden = "" if rows else " hidden"
    disabled = "" if eligible else " disabled"
    out.append(f"<form id='burn-all-form' class='bulk' method='post' action='{bulk_action}'{hidden}>{csrf}")
    for url, _ in eligible:
        out.append(f"<input type='hidden' name='url' value='{html_escape(url, quote=True)}'>")
    out.append(f"<button class='burn' type='submit' title='Remove unprotected links from the queue and RSS feeds'{disabled}>🔥 Burn all</button></form>")
    out.append("</div><h3 class='lifecycle-hero'>Capture → Close → Search → Organize → Revisit → 🔥 Burn</h3><div class='filters'><input id='search' type='search' placeholder='Search titles, URLs, descriptions or groups… (/)' aria-label='Search links' autocomplete='off'>"
               "<details id='group-filter' class='group-filter'><summary id='group-filter-label'>All groups</summary>"
               "<div class='group-filter-panel'><div class='group-filter-actions'><button id='groups-all' type='button'>Select all</button><button id='groups-none' type='button'>Clear all</button></div><div id='group-options' role='group' aria-label='Visible groups'>")
    for name in sorted(groups, key=str.casefold):
        escaped_name = html_escape(name, quote=True)
        out.append("<label><input type='checkbox' value='{}' checked> <span>{}</span></label>".format(escaped_name, html_escape(name)))
    out.append("</div></div></details><select id='sort-links' aria-label='Sort links'><option value='recent'>Newest first</option><option value='title'>Title A–Z</option></select>"
               "<select id='view-mode' aria-label='Link display'><option value='compact'>Compact</option><option value='detailed'>Detailed</option><option value='magazine'>Magazine</option></select><label for='group-layout'>Groups</label><select id='group-layout'><option value='grid'>Grid</option><option value='vertical'>Vertical</option></select>"
               "<button id='clear-filters' type='button'>Reset filters</button><button id='collapse-all' type='button'>Collapse all</button><button id='expand-all' type='button'>Expand all</button></div>"
               "<div class='queue-status'><span class='meta' id='matches' aria-live='polite'></span><span class='meta' id='live-status' role='status'>Live updates</span><span class='meta' id='browser-connection'>🖥 Server</span><span class='meta' id='action-status' role='status'></span></div>"
               )
    out.append("<div class='queue-guide meta' aria-label='Reading queue guide'>"
               "<div class='queue-guide-column'><strong>Browser state</strong>"
               "<span><span class='tab-presence' data-state='open' aria-hidden='true'>●</span> Open</span>"
               "<span><span class='tab-presence' data-state='closed' aria-hidden='true'>○</span> Closed</span>"
               "<span>📌 Pinned</span>"
               "<span class='queue-guide-note'>× Close: enabled when a matching unpinned tab is open.</span>"
               "<span class='queue-guide-note'>Browser controls need extension 1.3+ and site access.</span></div>"
               "<div class='queue-guide-column'><strong>Link actions</strong>"
               "<span>↪ Move or drag</span><span>⊟ Ungroup</span><span>🔥 Burn</span>"
               "<span class='queue-guide-note'>Close and Ungroup keep links. Burn removes links from the queue and RSS.</span>"
               "<span class='queue-guide-note'>🔒 Protect group from bulk Burn. Bulk Burn is off during filtering.</span>"
               "<span class='queue-guide-note'>Burn can close matching unpinned tabs (bulk: extension 1.9+). Recurring URLs are grouped, never deleted automatically.</span></div></div></header>"
               f"<main data-revision='{revision}' data-rss='{str('@aggregate' not in RSS_DISABLED).lower()}'>")
    for name in sorted(groups, key=str.casefold):
        entries = groups[name]
        locked = name in protected
        state = "true" if locked else "false"
        label = "Unprotect group" if locked else "Protect group"
        lock_icon = "🔒" if locked else "🔓"
        name_attr = html_escape(name, quote=True)
        out.append(f"<section data-name='{html_escape(name, quote=True)}' data-tone='{group_tone(name)}' data-protected='{state}' data-rss='{str(name not in RSS_DISABLED).lower()}'><div class='group'><h2><button class='collapse-group' type='button' aria-expanded='true'><span class='chevron' aria-hidden='true'>▾</span> {html_escape(name)} ({len(entries)})</button></h2>"
                   f"<div class='group-tools'><form class='protect-group' method='post' action='{protect_action}'>{csrf}<input type='hidden' name='group' value='{name_attr}'><input type='hidden' name='protected' value='{0 if locked else 1}'><button type='submit' aria-pressed='{state}' aria-label='{label}' title='{label}'>{lock_icon} {('Protected' if locked else 'Protect')}</button></form><span class='meta visible-count'></span><span class='workspace-tools' hidden><button type='button' data-workspace='close-group' title='Close matching unpinned browser tabs; retain links'>Close tabs</button><button type='button' data-workspace='ungroup-group' title='Ungroup matching browser tabs; retain links'>Ungroup</button></span><button type='button' class='expand' aria-pressed='false' aria-label='Maximize group' title='Maximize group'>↗</button><form class='bulk' method='post' action='{bulk_action}'>{csrf}<input type='hidden' name='group' value='{name_attr}'>")
        for url, _ in ([] if locked else [(u,i) for u,i in entries if not i.get("protected")]):
            out.append(f"<input type='hidden' name='url' value='{html_escape(url, quote=True)}'>")
        disabled = " disabled" if locked else ""
        out.append(f"<button class='burn' type='submit' title='Remove unprotected links in this group'{disabled}>🔥 Burn group</button></form></div></div><ul tabindex='0' aria-label='Group links'>")
        for url, item in entries:
            safe_url = html_escape(url, quote=True)
            title = html_escape(item["title"])
            title_attr = html_escape(item["title"], quote=True)
            parsed = web_url(url)
            clickable = parsed is not None
            link = (f"<a data-tabfeed-revisit href='{safe_url}' target='_blank' rel='noopener noreferrer'>{title}</a>"
                    if clickable else title)
            icon = safe_favicon(item.get("favicon"))
            icon_html = (f"<img class='link-icon' src='{html_escape(icon, quote=True)}' alt='' width='16' height='16' loading='lazy'>"
                         if icon else "<span class='link-icon icon-placeholder' aria-hidden='true'>·</span>")
            preview = safe_favicon(item.get("preview"), 65536)
            preview_html = f"<img class='article-preview' src='{html_escape(preview, quote=True)}' alt='' loading='lazy'>" if preview else ""
            description = html_escape(item.get("description", ""))
            labels = (("Type", "content_type"), ("Author", "author"), ("Publisher", "publisher"),
                      ("Published", "published"), ("Updated", "modified"), ("Topics", "keywords"),
                      ("Headings", "headings"), ("Language", "language"), ("Canonical", "canonical"))
            metadata_html = " · ".join(html_escape(label + ": " + item[key]) for label, key in labels if item.get(key))
            pattern = html_escape(recurring_signature(url), quote=True)
            out.append(f"<li data-pattern='{pattern}'><span class='drag-handle' draggable='true' title='Drag to another group' aria-hidden='true'>⠿</span>"
                       f"{preview_html}{icon_html}<div class='link-content'><span class='link-title' title='{title_attr}'>{link}</span><small title='{safe_url}'><span class='link-domain'>{html_escape(parsed.hostname if parsed else url)}</span><span class='link-url'>{safe_url}</span></small>"
                       f"<p class='description'>{description}</p><p class='rich-metadata'>{metadata_html}</p></div><div class='row-actions'>"
                       "<span class='workspace-tools' hidden><span class='tab-presence' role='img' aria-label='Browser status unknown'>·</span><button type='button' data-workspace='close' aria-label='Close browser tabs, keep link' title='Close browser tabs, keep link'>×</button><button type='button' data-workspace='ungroup' aria-label='Ungroup browser tabs' title='Ungroup browser tabs'>⊟</button></span>"
                       "<button class='move-link' type='button' aria-label='Move link to group' title='Move link to group'>↪</button>"
                       f"<form method='post' action='{action}'>{csrf}"
                       f"<input type='hidden' name='url' value='{safe_url}'>"
                       f"<button class='burn burn-one' type='submit'{' disabled' if locked or item.get('protected') else ''} aria-label='Burn link' title='Burn link — remove from the queue and RSS feeds; close matching unpinned tabs with the extension'>🔥</button></form></div></li>")
        out.append("</ul></section>")
    out.append("</main><p id='empty-search' hidden>No matching links.</p>")
    empty_hidden = " hidden" if groups else ""
    out.append(f"<p id='empty-queue'{empty_hidden}>No unread tabs.</p>")
    out.append("<dialog id='move-dialog' aria-labelledby='move-title'><form id='move-form' method='dialog'><h2 id='move-title'>Move link to group</h2>"
               "<p id='move-link-title' class='meta'></p><label for='move-target'>Existing group</label><select id='move-target'></select>"
               "<label for='move-new'>Or create a group</label><input id='move-new' type='text' maxlength='120' placeholder='New group name'>"
               "<p class='meta'>Manual assignments survive synchronization and do not change browser tab groups.</p>"
               "<p id='move-error' role='status'></p><div class='dialog-actions'><button id='move-auto' type='button'>Use automatic group</button>"
               "<button id='move-cancel' type='button'>Cancel</button><button type='submit' class='primary'>Move</button></div></form></dialog>")
    out.append(f"<script>{QUEUE_SCRIPT}</script></body></html>")
    return "\n".join(out)


class Handler(BaseHTTPRequestHandler):
    server_version = "tabfeed/1.0"

    def _send(self, code, body, ctype="text/plain; charset=utf-8"):
        data = body.encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(data)))
        path = urlparse(self.path).path
        if TOKEN and (path in ("/push", "/feed.xml", "/opml.xml") or path.startswith("/feed/")):
            self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Cache-Control", "no-store")
        self.send_header("Referrer-Policy", "no-referrer")
        self.send_header("X-Robots-Tag", "noindex, nofollow, noarchive")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Content-Security-Policy", f"default-src 'none'; script-src 'sha256-{QUEUE_SCRIPT_HASH}'; style-src 'self'; img-src 'self' data:; connect-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'")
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
        if urlparse(self.path).path != "/push" or not TOKEN:
            return self._send(403, "forbidden\n")
        self.send_response(204)
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
        self.send_header("Access-Control-Allow-Headers", "Content-Type")
        self.end_headers()

    def do_GET(self):
        u = urlparse(self.path)
        qs = parse_qs(u.query)
        if u.path in ("/tabfeed.svg", "/favicon.ico"):
            # Reuse the extension icon in source checkouts and packaged images.
            icon = Path(__file__).with_name("tabfeed.svg")
            if not icon.is_file():
                icon = Path(__file__).resolve().parent.parent / "extension" / "icons" / "tabfeed.svg"
            return self._send(200, icon.read_text(encoding="utf-8"), "image/svg+xml")
        if u.path == "/queue.css":
            # Public static asset contains no deployment data or credentials.
            return self._send(200, Path(__file__).with_name("queue.css").read_text(encoding="utf-8"), "text/css; charset=utf-8")
        if u.path == "/" and "token" not in qs:
            with LOCK:
                n = len(ITEMS)
            return self._send(200, f"tabfeed running, {n} tabs\n")
        if not self._authorized(qs):
            return self._send(403, "forbidden\n")
        # Clean existing self-captures on authenticated reads, including links
        # stored with a previous token but the same public server origin.
        try:
            with LOCK:
                purge_self_links(self._base())
                revision = STATE_REVISION
        except OSError:
            return self._send(500, "state persistence failed\n")
        if u.path == "/revision":
            return self._send(200, json.dumps({"revision": revision, "merge": True}), "application/json")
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
        if u.path in ("/api/burn", "/api/retained"):
            return self._api_burn(retain=u.path == "/api/retained")
        if u.path not in ("/push", "/read", "/move", "/bulk-read", "/protect", "/rename-group", "/add-url", "/rss-policy"):
            return self._send(404, "not found\n")
        if not self._authorized(qs):
            return self._send(403, "forbidden\n")
        if u.path in ("/read", "/move", "/bulk-read", "/protect", "/rename-group", "/add-url", "/rss-policy"):
            return self._form_action(u.path)
        try:
            n = int(self.headers.get("Content-Length", "0"))
            if n < 0 or n > 10_000_000:
                return self._send(413, "too large\n")
            payload = json.loads(self.rfile.read(n).decode("utf-8"))
            tabs = payload["tabs"]
            if not isinstance(tabs, list) or not all(isinstance(t, dict) for t in tabs):
                raise ValueError("tabs must be a list")
        except (ValueError, KeyError, TypeError, UnicodeError):
            return self._send(400, "bad request\n")
        try:
            with LOCK:
                apply_snapshot(tabs, self._base())
                count = len(ITEMS)
        except OSError:
            return self._send(500, "state persistence failed\n")
        self._send(200, json.dumps({"ok": True, "tabs": count}), "application/json")

    def _form_action(self, path):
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
            if (path not in ("/protect", "/rename-group", "/rss-policy") and not urls) or len(urls) > 10000:
                return self._send(400, "missing or too many urls\n")
            group = None
            if path in ("/protect", "/bulk-read"):
                group = (form.get("group") or [None])[0]
                if group is not None and (not group or len(group) > 256 or clean_text(group, 256) != group):
                    return self._send(400, "invalid group name\n")
                if path == "/protect" and (group is None or form.get("protected") not in (["0"], ["1"])):
                    return self._send(400, "invalid protection request\n")
            if path == "/move" and form.get("automatic") != ["1"]:
                group = (form.get("group") or [""])[0].strip()
                if not group or len(group) > 120 or any(ord(c) < 32 or ord(c) == 127 for c in group):
                    return self._send(400, "invalid group name\n")
        except (ValueError, UnicodeError):
            return self._send(400, "bad request\n")
        try:
            with LOCK:
                if path == '/rss-policy':
                    name = (form.get('group') or [''])[0]
                    if not name or clean_text(name, 256) != name or form.get('enabled') not in (['0'], ['1']):
                        return self._send(400, 'invalid RSS policy\n')
                    updated = RSS_DISABLED - {name} if form['enabled'] == ['1'] else RSS_DISABLED | {name}
                    save(sorted(updated), path=STATE_PATH + '.rss.json')
                    RSS_DISABLED.clear()
                    RSS_DISABLED.update(updated)
                    changed = True
                elif path == "/protect":
                    changed = set_group_protection(group, form["protected"] == ["1"])
                elif path == "/rename-group":
                    source = (form.get("group") or [""])[0]
                    name = (form.get("name") or [""])[0].strip()
                    if not source or not name or clean_text(name, 120) != name or any(ord(c)<32 or ord(c)==127 for c in name):
                        return self._send(400, "invalid group name\n")
                    if source != name and (name in PROTECTED_GROUPS or any(section(i)==name for i in ITEMS.values())):
                        return self._send(409, "group exists\n")
                    if source in PROTECTED_GROUPS:
                        set_group_protection(name, True)
                    changed = move_links([u for u,i in ITEMS.items() if section(i)==source], name)
                    if source != name and source in PROTECTED_GROUPS:
                        set_group_protection(source, False)
                elif path == "/add-url":
                    url = urls[0]
                    if len(urls)!=1 or web_url(url) is None or is_self_url(url,self._base()):
                        return self._send(400, "invalid URL\n")
                    old = ITEMS.get(url)
                    if old:
                        commit_items({**ITEMS,url:{**old,"read":False}})
                    else:
                        apply_snapshot([{"url":url,"title":url,"category":"Other"}],self._base())
                    changed = True
                elif path == "/move":
                    changed = move_links(urls, group)
                else:
                    changed = mark_read(urls, bulk=path == "/bulk-read" or len(set(urls)) > 1, group=group)
        except OSError:
            return self._send(500, "state persistence failed\n")
        if self.headers.get("Accept") == "application/json":
            key = {"move": "moved", "protect": "protected"}.get(path.lstrip("/"), "burned")
            return self._send(200, json.dumps({"ok": True, key: changed}), "application/json")
        self.send_response(303)
        self.send_header("Location", "/queue" + ("?" + urlencode({"token": TOKEN}) if TOKEN else ""))
        self.send_header("Cache-Control", "no-store")
        self.send_header("Referrer-Policy", "no-referrer")
        self.send_header("Content-Length", "0")
        self.end_headers()

    def _api_burn(self, retain=False):
        """Authenticate an extension burn or verify already-retained links."""
        # Extension background fetches have host permission. Ordinary cross-origin
        # web pages cannot send the custom header: this route does not enable CORS.
        if self.headers.get("X-TabFeed-Action") != ("retain" if retain else "burn") or (TOKEN and not hmac.compare_digest(
                self.headers.get("Authorization", "").encode(), ("Bearer " + TOKEN).encode())):
            return self._send(403, "forbidden\n")
        if self.headers.get_content_type() != "application/json":
            return self._send(415, "expected JSON\n")
        try:
            n = int(self.headers.get("Content-Length", "0"))
            if n < 0 or n > 10_000_000:
                return self._send(413, "too large\n")
            payload = json.loads(self.rfile.read(n).decode("utf-8"))
            provided, urls = payload["csrf"], payload["urls"]
            if not isinstance(provided, str) or not hmac.compare_digest(provided.encode(), csrf_token().encode()):
                return self._send(403, "invalid action form; refresh the queue and retry\n")
            if not isinstance(urls, list) or not urls or len(urls) > 10000 or not all(isinstance(url, str) for url in urls):
                raise ValueError("invalid urls")
        except (ValueError, KeyError, TypeError, UnicodeError):
            return self._send(400, "bad request\n")
        try:
            with LOCK:
                if retain:
                    retained = [url for url in dict.fromkeys(urls) if url in ITEMS and not ITEMS[url].get("read", False)]
                    return self._send(200, json.dumps({"ok": True, "retained": retained}), "application/json")
                scope = payload.get("scope", "individual")
                group = payload.get("group")
                if scope not in ("individual", "bulk") or (group is not None and (scope != "bulk" or not isinstance(group, str) or not group or len(group) > 256)):
                    return self._send(400, "invalid burn scope\n")
                burned = mark_read(urls, bulk=scope == "bulk" or len(set(urls)) > 1, group=group)
        except OSError:
            return self._send(500, "state persistence failed\n")
        return self._send(200, json.dumps({"ok": True, "burned": burned}), "application/json")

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
