const DEFAULTS = TABFEED_DEFAULTS;
let timer = null;

function categorize(tab) {
  let host = "";
  try { host = new URL(tab.url).hostname.toLowerCase(); } catch (_) {}
  const text = ((tab.title || "") + " " + tab.url).toLowerCase();
  for (const cat of CATEGORIES) {
    if (cat.privateIp && /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(host)) return cat.name;
    if (cat.hosts.some(h => host === h || host.endsWith("." + h))) return cat.name;
  }
  for (const cat of CATEGORIES) {
    if (cat.words.some(w => text.includes(w))) return cat.name;
  }
  return FALLBACK_CATEGORY;
}

function skip(tab) {
  return tab.incognito || !tab.url || /^(about:|moz-extension:|chrome:|view-source:)/.test(tab.url);
}

async function collect() {
  const tabs = (await browser.tabs.query({})).filter(t => !skip(t));
  const titles = new Map();
  const out = [];
  for (const t of tabs) {
    let group = "";
    if (t.groupId != null && t.groupId !== -1) {
      if (!titles.has(t.groupId)) {
        let name = "Tab group " + t.groupId;
        if (browser.tabGroups && browser.tabGroups.get) {
          try { const g = await browser.tabGroups.get(t.groupId); if (g.title) name = g.title; } catch (_) {}
        }
        titles.set(t.groupId, name);
      }
      group = titles.get(t.groupId);
    }
    out.push({ title: t.title || t.url, url: t.url, group, category: categorize(t) });
  }
  return out;
}

async function sync() {
  const cfg = await browser.storage.local.get(DEFAULTS);
  try {
    const tabs = await collect();
    // Never push an empty list: that is what a closing browser looks like.
    if (tabs.length === 0) return;
    const url = cfg.serverUrl.replace(/\/+$/, "") + "/push?token=" + encodeURIComponent(cfg.token);
    const res = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "text/plain" },   // keeps it a simple request, no CORS preflight
      body: JSON.stringify({ tabs })
    });
    if (!res.ok) throw new Error("server said " + res.status);
    await browser.storage.local.set({ lastSync: { ok: true, count: tabs.length, at: Date.now() } });
  } catch (e) {
    await browser.storage.local.set({ lastSync: { ok: false, error: String(e.message || e), at: Date.now() } });
  }
}

function schedule() {
  clearTimeout(timer);
  timer = setTimeout(sync, 1500);
}

browser.tabs.onCreated.addListener(schedule);
browser.tabs.onAttached.addListener(schedule);
browser.tabs.onRemoved.addListener((id, info) => {
  if (info && info.isWindowClosing) return;   // don't wipe the feed while the browser shuts down
  schedule();
});
browser.tabs.onUpdated.addListener((id, change) => {
  if ("url" in change || "title" in change || "groupId" in change) schedule();
});
if (browser.tabGroups) {
  if (browser.tabGroups.onUpdated) browser.tabGroups.onUpdated.addListener(schedule);
  if (browser.tabGroups.onRemoved) browser.tabGroups.onRemoved.addListener(schedule);
}
browser.runtime.onMessage.addListener(msg => { if (msg === "sync-now") return sync(); });
browser.runtime.onStartup.addListener(schedule);
browser.runtime.onInstalled.addListener(schedule);
browser.alarms.create("resync", { periodInMinutes: 5 });
browser.alarms.onAlarm.addListener(a => { if (a.name === "resync") sync(); });
