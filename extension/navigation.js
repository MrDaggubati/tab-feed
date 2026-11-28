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

async function authorizedQueueSender(sender, cfg) {
  const source = sender.tab;
  if (!source || sender.id !== browser.runtime.id || sender.frameId !== 0 || source.incognito ||
      !isQueueUrl(sender.url, cfg) || !isQueueUrl(source.url, cfg)) return null;
  const current = await browser.tabs.get(source.id);
  if (current.incognito || !isQueueUrl(current.url, cfg) || current.cookieStoreId !== source.cookieStoreId) return null;
  return current;
}

async function revisit(msg, sender) {
  const cfg = await browser.storage.local.get(TABFEED_DEFAULTS);
  const destination = parseWebUrl(msg.url);
  const current = await authorizedQueueSender(sender, cfg);
  if (!destination || !current || isTabFeedUrl(destination.href, cfg)) return {ok: false};
  const tabs = await browser.tabs.query({});
  const matches = tabs.filter(tab => !tab.incognito && tab.cookieStoreId === current.cookieStoreId &&
    parseWebUrl(tab.url)?.href === destination.href);
  matches.sort((a, b) => Number(Boolean(b.pinned)) - Number(Boolean(a.pinned)) ||
    (b.lastAccessed || 0) - (a.lastAccessed || 0) || a.id - b.id);
  if (matches.length) {
    await browser.tabs.update(matches[0].id, {active: true});
    await browser.windows.update(matches[0].windowId, {focused: true});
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
    body: JSON.stringify({urls, csrf: msg.csrf})});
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
