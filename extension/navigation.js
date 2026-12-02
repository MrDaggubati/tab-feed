// Shared by the background and settings popup. No page receives extension credentials.
function parseWebUrl(value) {
  try {
    const url = new URL(value);
    return ['http:', 'https:'].includes(url.protocol) && !url.username && !url.password ? url : null;
  } catch (_) { return null; }
}

function hostPermission(server) {
  // Match patterns do not support port restrictions; the runtime checks exact origin.
  return `${server.protocol}//${server.hostname}/*`;
}

function isTabFeedUrl(value, cfg) {
  const url = parseWebUrl(value);
  const server = parseWebUrl(cfg.serverUrl);
  return Boolean(url && server && url.origin === server.origin);
}

function isQueueUrl(value, cfg) {
  const url = parseWebUrl(value);
  return Boolean(url && isTabFeedUrl(value, cfg) &&
    ['/', '/queue'].includes(url.pathname) &&
    (cfg.token ? url.searchParams.get('token') === cfg.token : url.pathname === '/queue'));
}

async function injectQueue(id, cfg) {
  cfg = cfg || await browser.storage.local.get(TABFEED_DEFAULTS);
  const tab = await browser.tabs.get(id);
  if (tab.incognito || !isQueueUrl(tab.url, cfg)) return;
  const server = parseWebUrl(cfg.serverUrl);
  if (!await browser.permissions.contains({origins: [hostPermission(server)]})) return;
  await browser.tabs.executeScript(id, {file: 'queue-navigation.js', runAt: 'document_idle', allFrames: false});
}

async function injectOpenQueues(cfg) {
  try {
    const tabs = await browser.tabs.query({});
    await Promise.allSettled(tabs.filter(tab => !tab.incognito && isQueueUrl(tab.url, cfg))
      .map(tab => injectQueue(tab.id, cfg)));
  } catch (_) { /* normal link navigation remains available */ }
}

function isLocalQueueUrl(value) {
  try { const u = new URL(value), expected = new URL(browser.runtime.getURL('local-queue.html')); return u.protocol === expected.protocol && u.host === expected.host && u.pathname === expected.pathname; } catch (_) { return false; }
}
async function authorizedQueueSender(sender, cfg, allowLocal = false) {
  const allowed = value => isQueueUrl(value, cfg) || (allowLocal && isLocalQueueUrl(value));
  const source = sender.tab;
  if (!source || sender.id !== browser.runtime.id || sender.frameId !== 0 || source.incognito ||
      !allowed(sender.url) || !allowed(source.url)) return null;
  const current = await browser.tabs.get(source.id);
  if (!current) return null;
  if (current.incognito || !allowed(current.url) || current.cookieStoreId !== source.cookieStoreId) return null;
  return current;
}

async function revisit(msg, sender) {
  const cfg = await browser.storage.local.get(TABFEED_DEFAULTS);
  const destination = parseWebUrl(msg.url);
  const current = await authorizedQueueSender(sender, cfg, true);
  if (!destination || !current || isTabFeedUrl(destination.href, cfg)) return {ok: false};
  const tabs = await browser.tabs.query({});
  const matches = tabs.filter(tab => !tab.incognito && tab.cookieStoreId === current.cookieStoreId &&
    (parseWebUrl(tab.url)?.href === destination.href || parseWebUrl(tab.pendingUrl)?.href === destination.href));
  matches.sort((a, b) => Number(Boolean(b.pinned)) - Number(Boolean(a.pinned)) ||
    (b.lastAccessed || 0) - (a.lastAccessed || 0) || a.id - b.id);
  if (matches.length) {
    // Recheck identity after the lookup; a tab can navigate or close in between.
    const match = await browser.tabs.get(matches[0].id);
    if (!match || match.incognito || match.cookieStoreId !== current.cookieStoreId || (parseWebUrl(match.url)?.href !== destination.href && parseWebUrl(match.pendingUrl)?.href !== destination.href)) return {ok:false};
    await browser.tabs.update(match.id, {active: true});
    await browser.windows.update(match.windowId, {focused: true});
  } else {
    const options = {url: destination.href, windowId: current.windowId, active: true};
    if (current.cookieStoreId) options.cookieStoreId = current.cookieStoreId;
    await browser.tabs.create(options);
    await browser.windows.update(current.windowId, {focused: true});
  }
  return {ok: true};
}

// Serialize rapid clicks so a newly created tab is visible to the next query.
let navigationTail = Promise.resolve();
function enqueueNavigation(msg, sender) {
  const result = navigationTail.then(() => revisit(msg, sender)).catch(() => ({ok: false}));
  navigationTail = result;
  return result;
}

async function requestJson(url, options) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 10000);
  try {
    const response = await fetch(url, {credentials: 'omit', redirect: 'error', cache: 'no-store',
      referrerPolicy: 'no-referrer', ...options, signal: controller.signal});
    if (!response.ok) throw new Error('HTTP ' + response.status);
    return await response.json();
  } finally { clearTimeout(timer); }
}

function matchingBurnTab(tab, source, destinations, cfg) {
  if (!tab || tab.id === source.id || tab.incognito || tab.pinned ||
      tab.cookieStoreId !== source.cookieStoreId || isTabFeedUrl(tab.url, cfg)) return false;
  return destinations.has(parseWebUrl(tab.url)?.href);
}

async function burn(msg, sender) {
  const cfg = await browser.storage.local.get(TABFEED_DEFAULTS);
  const source = await authorizedQueueSender(sender, cfg);
  const server = parseWebUrl(cfg.serverUrl);
  if (!source || !server || typeof msg.csrf !== 'string' || !/^[a-f0-9]{64}$/.test(msg.csrf) ||
      !Array.isArray(msg.urls) || !msg.urls.length || msg.urls.length > 10000 ||
      !msg.urls.every(url => typeof url === 'string' && url.length <= 16384)) return {ok: false};
  const urls = [...new Set(msg.urls)];
  const requested = new Set(urls);
  const destinations = new Set(urls.map(url => parseWebUrl(url)?.href).filter(Boolean));
  // Snapshot candidates at user initiation. Do not close tabs opened after the burn.
  const candidates = (await browser.tabs.query({})).filter(tab => matchingBurnTab(tab, source, destinations, cfg));
  const headers = {'Content-Type': 'application/json', 'X-TabFeed-Action': 'burn'};
  if (cfg.token) headers.Authorization = 'Bearer ' + cfg.token;
  const result = await requestJson(new URL('/api/burn', server.origin).href, {method: 'POST', headers,
    body: JSON.stringify({urls, csrf: msg.csrf, scope: msg.scope === "bulk" ? "bulk" : "individual", ...(msg.scope === "bulk" && msg.group ? {group: msg.group} : {})})});
  if (!result?.ok || !Array.isArray(result.burned) || !result.burned.every(url => requested.has(url))) return {ok: false};
  const acknowledged = new Set(result.burned.map(url => parseWebUrl(url)?.href).filter(Boolean));
  let closed = 0, failed = 0;
  for (const candidate of candidates) {
    const destination = parseWebUrl(candidate.url)?.href;
    if (!acknowledged.has(destination)) continue;
    try {
      // Recheck identity, pin state and container after the server commits the burn.
      const current = await browser.tabs.get(candidate.id);
      if (!matchingBurnTab(current, source, acknowledged, cfg) || parseWebUrl(current.url)?.href !== destination) continue;
      await browser.tabs.remove(current.id);
      closed++;
    } catch (_) { failed++; }
  }
  return {ok: true, burned: new Set(result.burned).size, closed, failed};
}
function enqueueBurn(msg, sender) {
  // Share the navigation queue, so revisit and burn do not race one another.
  const result = navigationTail.then(() => burn(msg, sender)).catch(() => ({ok: false}));
  navigationTail = result;
  return result;
}

// Browser-only workspace operations. Closing requires a current retained-link
// acknowledgement; neither operation mutates the server's reading state.
async function workspace(msg, sender) {
  const cfg = await browser.storage.local.get(TABFEED_DEFAULTS);
  const source = await authorizedQueueSender(sender, cfg);
  if (!source || !['status', 'close', 'ungroup'].includes(msg.action) ||
      !Array.isArray(msg.urls) || msg.urls.length > 10000 ||
      !msg.urls.every(url => typeof url === 'string' && url.length <= 16384 && parseWebUrl(url))) return {ok:false};
  const urls = [...new Set(msg.urls)];
  const destinations = new Set(urls.map(url => parseWebUrl(url).href));
  const eligible = tab => tab && tab.id !== source.id && !tab.incognito &&
    tab.cookieStoreId === source.cookieStoreId && !isTabFeedUrl(tab.url, cfg) && destinations.has(parseWebUrl(tab.url)?.href);
  const tabs = (await browser.tabs.query({})).filter(eligible);
  if (msg.action === 'status') {
    const states = Object.create(null);
    for (const url of urls) states[url] = {open:0, pinned:0, grouped:0};
    const byUrl = new Map();
    for (const url of urls) { const key = parseWebUrl(url).href; if (!byUrl.has(key)) byUrl.set(key, []); byUrl.get(key).push(states[url]); }
    for (const tab of tabs) for (const state of byUrl.get(parseWebUrl(tab.url).href) || []) {
      state.open++; if (tab.pinned) state.pinned++; if (!tab.pinned && tab.groupId >= 0) state.grouped++;
    }
    return {ok:true, states, canUngroup: typeof browser.tabs.ungroup === 'function'};
  }
  if (msg.action === 'ungroup' && typeof browser.tabs.ungroup !== 'function') return {ok:false, unsupported:true};
  if (!urls.length || typeof msg.csrf !== 'string' || !/^[a-f0-9]{64}$/.test(msg.csrf)) return {ok:false};
  const server = parseWebUrl(cfg.serverUrl);
  const headers = {'Content-Type':'application/json', 'X-TabFeed-Action':'retain'};
  if (cfg.token) headers.Authorization = 'Bearer ' + cfg.token;
  const result = await requestJson(new URL('/api/retained', server.origin).href, {method:'POST', headers, body:JSON.stringify({urls, csrf:msg.csrf})});
  const requested = new Set(urls);
  if (!result?.ok || !Array.isArray(result.retained) || !result.retained.every(url => requested.has(url))) return {ok:false};
  const retained = new Set(result.retained.map(url => parseWebUrl(url).href));
  let changed = 0, failed = 0;
  for (const candidate of tabs) {
    const url = parseWebUrl(candidate.url).href;
    if (!retained.has(url)) continue;
    try {
      const current = await browser.tabs.get(candidate.id);
      if (!eligible(current) || current.pinned || parseWebUrl(current.url).href !== url) continue;
      if (msg.action === 'close') await browser.tabs.remove(current.id);
      else { if (!(current.groupId >= 0)) continue; await browser.tabs.ungroup([current.id]); }
      changed++;
    } catch (_) { failed++; }
  }
  return {ok:true, changed, failed};
}
function enqueueWorkspace(msg, sender) {
  if (msg.action === 'status') return workspace(msg, sender).catch(() => ({ok:false}));
  const result = navigationTail.then(() => workspace(msg, sender)).catch(() => ({ok:false}));
  navigationTail = result;
  return result;
}

// A single background queue owns workspace discovery and creation across popup lifetimes.
function enqueueOpenQueue(mode) {
  const result = navigationTail.then(async () => {
    const cfg = await browser.storage.local.get(TABFEED_DEFAULTS);
    const local = mode === 'local';
    const target = new URL(local ? browser.runtime.getURL('local-queue.html') : '/queue', local ? browser.runtime.getURL('') : cfg.serverUrl);
    if (!local && cfg.token) target.searchParams.set('token', cfg.token);
    const matches = value => {
      try {
        const u = new URL(value);
        return u.protocol === target.protocol && u.host === target.host && u.pathname === target.pathname && (local || !cfg.token || u.searchParams.get('token') === cfg.token);
      } catch (_) { return false; }
    };
    const tabs = await browser.tabs.query({});
    const existing = tabs.find(t => !t.incognito && (matches(t.url) || matches(t.pendingUrl)));
    if (existing) {
      await browser.tabs.update(existing.id, {active:true});
      await browser.windows.update(existing.windowId, {focused:true});
    } else await browser.tabs.create({url:target.href, active:true});
    return {ok:true};
  }).catch(() => ({ok:false}));
  navigationTail = result;
  return result;
}

// Read only an explicitly selected, already open page in the same container.
async function readArticle(msg, sender) {
  try {
    const cfg = await browser.storage.local.get({...TABFEED_DEFAULTS,metadataEnabled:false});
    const source = await authorizedQueueSender(sender,cfg,true), url = parseWebUrl(msg.url);
    if (!source || !url || isTabFeedUrl(url.href,cfg)) return {ok:false,reason:'Unavailable page'};
    if (!await metadataAllowed(cfg)) return {ok:false,reason:'Enable website content access in Tab Feed settings first.'};
    const tabs=await browser.tabs.query({});
    const target=tabs.find(t=>!t.incognito && t.cookieStoreId===source.cookieStoreId && t.status==='complete' && parseWebUrl(t.url)?.href===url.href);
    if (!target) return {ok:false,reason:'Open the original page first, then return and retry reading.'};
    const result=(await browser.tabs.executeScript(target.id,{file:'reader-page.js',allFrames:false,runAt:'document_idle'}))?.[0];
    const current=await browser.tabs.get(target.id);
    if (!current || current.incognito || current.cookieStoreId!==source.cookieStoreId || current.url!==target.url || result?.url!==target.url || !await metadataAllowed(await browser.storage.local.get({...TABFEED_DEFAULTS,metadataEnabled:false}))) return {ok:false,reason:'Page or permission changed.'};
    const allowed=new Set(['h1','h2','h3','h4','p','li','pre','blockquote','table']);
    let remaining=100000; const blocks=[];
    for (const block of (Array.isArray(result.blocks)?result.blocks:[]).slice(0,500)) {
      if (!allowed.has(block?.tag)||typeof block.text!=='string') continue;
      const text=block.text.slice(0,Math.min(12000,remaining)); if(text) blocks.push({tag:block.tag,text}); remaining-=text.length; if(remaining<=0) break;
    }
    return blocks.length?{ok:true,blocks}:{ok:false,reason:'No readable article found. Open the original page.'};
  } catch (_) {return {ok:false,reason:'Article extraction unavailable. Open the original page.'};}
}
