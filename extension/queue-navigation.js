// Injected only into authenticated queue pages on the configured server.
// This isolated content script exposes no page-to-extension message bridge.
(async () => {
  if (globalThis.tabFeedNavigationInstalled) return;
  globalThis.tabFeedNavigationInstalled = true;
  const ready = (async () => { try {
    const response = await browser.runtime.sendMessage({type: 'tabfeed-queue-ready'});
    return Boolean(response?.ok);
  } catch (_) { return false; } })();
  const connection = document.getElementById('browser-connection');
  void ready.then(ok => { if (connection && ok && location.protocol !== 'moz-extension:') connection.title = 'Browser extension connected'; });
  document.addEventListener('click', async event => {
    if (!event.isTrusted || event.defaultPrevented || event.button !== 0 ||
        event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
    const link = event.target.closest?.('a[data-tabfeed-revisit]');
    if (!link || !['http:', 'https:'].includes(link.protocol)) return;
    event.preventDefault();
    try {
      if (!await ready) throw Error('Navigation unavailable');
      const result = await browser.runtime.sendMessage({type: 'tabfeed-revisit', url: link.href});
      if (result?.ok) return;
    } catch (_) { /* an extension reload or revoked permission can interrupt navigation */ }
    // Do not create duplicates on uncertain failure. The user can explicitly open a new tab.
    alert('Tab Feed could not switch tabs. Refresh the queue or use Ctrl-click to open the link in a new tab.');
  }, true);
  // Trusted click only; no page-to-extension custom event bridge.
  document.addEventListener('click', async event => {
    if (!event.isTrusted || event.button !== 0) return;
    const button=event.target.closest?.('button.read-inline');
    if (!button) return;
    const url=button.closest('li')?.querySelector('input[name=url]')?.value;
    const pane=document.querySelector('.inline-reader:not([hidden])');
    const body=pane?.querySelector('.reader-body');
    if (!url || !body || pane.dataset.url!==url) return;
    body.textContent='Loading article…';
    let result;
    try { if(await ready) result=await browser.runtime.sendMessage({type:'tabfeed-read-article',url}); } catch (_) {}
    if (!body.isConnected || pane.hidden || pane.dataset.url!==url) return;
    if (!result?.ok) {body.textContent=result?.reason||'Reader unavailable. Open the original page.';return;}
    const allowed=new Set(['h1','h2','h3','h4','p','li','pre','blockquote','table']);
    body.replaceChildren(...result.blocks.filter(b=>allowed.has(b.tag)).map(b=>{
      const el=document.createElement(b.tag==='table'?'pre':b.tag==='li'?'p':b.tag);
      el.textContent=b.tag==='li'?'• '+b.text:b.text;return el;
    }));
  });
  if (document.querySelector('meta[name="tabfeed-workspace-api"][content="1"]')) {
    let checking = false, acting = false;
    const rowUrl = row => row.querySelector('input[name=url]')?.value;
    async function updatePresence() {
      if (checking || acting || document.visibilityState !== 'visible') return;
      checking = true;
      try {
        const rows = [...document.querySelectorAll('main li')].filter(row => rowUrl(row));
        const urls = [...new Set(rows.map(rowUrl))];
        // Bounded batches prevent large queues from exceeding the message limit.
        const states = new Map(); let canUngroup = false;
        for (let i = 0; i < urls.length; i += 500) {
          const result = await browser.runtime.sendMessage({type:'tabfeed-workspace', action:'status', urls:urls.slice(i,i+500)});
          if (!result?.ok) throw new Error('Status unavailable');
          for (const [url,state] of Object.entries(result.states)) states.set(url,state);
          canUngroup = result.canUngroup;
        }
        if (connection) connection.title = 'Browser extension connected';
        for (const row of rows) {
          const state = states.get(rowUrl(row)); if (!state) continue;
          const tools = row.querySelector('.workspace-tools'), badge = row.querySelector('.tab-presence');
          if (!tools || !badge) continue;
          tools.hidden = false;
          badge.dataset.state = state.pinned ? 'pinned' : state.open ? 'open' : 'closed';
          badge.textContent = state.pinned ? '📌' : state.open ? '●' : '○';
          badge.title = `${state.open} open, ${state.pinned} pinned in this browser container`;
          badge.setAttribute('aria-label', badge.title);
          tools.querySelector('[data-workspace=close]').disabled = state.open <= state.pinned;
          const ungroup = tools.querySelector('[data-workspace=ungroup]');
          ungroup.hidden = !canUngroup; ungroup.disabled = !state.grouped;
        }
        for (const group of document.querySelectorAll('main section')) {
          const tools = group.querySelector('.group-tools .workspace-tools'); if (!tools) continue;
          const groupStates = [...group.querySelectorAll('li')].map(row => states.get(rowUrl(row))).filter(Boolean);
          tools.hidden = false;
          tools.querySelector('[data-workspace=close-group]').disabled = !groupStates.some(s=>s.open>s.pinned);
          const ungroup = tools.querySelector('[data-workspace=ungroup-group]');
          ungroup.hidden = !canUngroup; ungroup.disabled = !groupStates.some(s=>s.grouped);
        }
      } catch (_) {
        if (connection) connection.title = 'Browser extension not connected';
        document.querySelectorAll('.workspace-tools').forEach(el => {el.hidden = true;});
      } finally { checking = false; }
    }
    document.addEventListener('click', async event => {
      if (!event.isTrusted || event.button !== 0 || event.defaultPrevented || acting) return;
      const button = event.target.closest?.('button[data-workspace]');
      if (!button || button.disabled || button.closest('[hidden]')) return;
      const kind = button.dataset.workspace, group = kind.endsWith('-group'), action = kind.split('-')[0];
      const rows = group ? [...button.closest('section').querySelectorAll('li')].filter(row=>!row.hidden) : [button.closest('li')];
      const urls = rows.map(rowUrl).filter(Boolean);
      if (!urls.length || (group && !confirm(`${action === 'close' ? 'Close' : 'Ungroup'} matching unpinned browser tabs for ${urls.length} visible saved links? Links stay in Tab Feed.`))) return;
      acting = true; button.disabled = true;
      document.documentElement.dataset.tabfeedWorkspacePending = 'true';
      const status = document.getElementById('action-status');
      try {
        const result = await browser.runtime.sendMessage({type:'tabfeed-workspace', action, urls, csrf:document.querySelector('meta[name=tabfeed-csrf]').content});
        if (!result?.ok) throw new Error('Action not confirmed');
        if (status) status.textContent = `${result.changed} browser tabs ${action === 'close' ? 'closed' : 'ungrouped'}. Saved links retained.${result.failed ? ` ${result.failed} failed.` : ''}`;
      } catch (_) { if (status) status.textContent = 'Browser action not confirmed; saved links retained.'; }
      finally { acting = false; button.disabled = false; delete document.documentElement.dataset.tabfeedWorkspacePending; void updatePresence(); }
    });
    const observer = new MutationObserver(() => void updatePresence());
    observer.observe(document.querySelector('main'), {childList:true});
    document.addEventListener('visibilitychange', () => void updatePresence());
    setInterval(() => void updatePresence(), 2000);
    void updatePresence();
  }
  // Older servers keep their ordinary read forms. Only intercept when the
  // server advertises the acknowledgement-based API.
  if (!document.querySelector('meta[name="tabfeed-burn-api"][content="1"]')) return;
  document.documentElement.dataset.tabfeedBurn = 'enabled';
  let intent = null, pending = false;
  document.addEventListener('click', event => {
    if (!event.isTrusted || event.button !== 0 || event.defaultPrevented) return;
    const button = event.target.closest?.('button.burn[type="submit"]');
    if (!button?.form || button.disabled) return;
    const current = {form: button.form, button};
    intent = current;
    setTimeout(() => { if (intent === current) intent = null; }, 0);
  }, true);
  document.addEventListener('submit', async event => {
    const form = event.target;
    // A programmatic requestSubmit is not sufficient to authorize tab closure.
    if (!event.isTrusted || event.defaultPrevented || !intent || intent.form !== form ||
        event.submitter !== intent.button) return;
    const button = intent.button;
    intent = null;
    const action = new URL(form.action, location.href);
    const page = new URL(location.href);
    if (form.method.toLowerCase() !== 'post' || action.origin !== page.origin || !['/read', '/bulk-read'].includes(action.pathname) ||
        action.searchParams.get('token') !== page.searchParams.get('token')) return;
    event.preventDefault();
    if (pending) return;
    const fields = new FormData(form);
    const urls = fields.getAll('url'), csrf = fields.get('csrf');
    if (!urls.length || typeof csrf !== 'string') return;
    const status = document.getElementById('action-status');
    pending = true;
    document.documentElement.dataset.tabfeedBurnPending = 'true';
    button.disabled = true;
    if (status) status.textContent = 'Burning links…';
    try {
      const result = await browser.runtime.sendMessage({type: 'tabfeed-burn', urls, csrf, scope: action.pathname === '/bulk-read' ? 'bulk' : 'individual', group: fields.get('group') || undefined});
      if (!result?.ok) throw new Error('Burn not confirmed');
      if (status) status.textContent = `${result.burned} links burned; ${result.closed} tabs closed.` +
        (result.failed ? ` ${result.failed} tabs could not be closed.` : '') + ' Pinned tabs and other containers stay open.';
    } catch (_) {
      if (status) status.textContent = 'Burn not confirmed. No additional tabs will be closed. Refresh the queue before retrying.';
    } finally {
      pending = false;
      delete document.documentElement.dataset.tabfeedBurnPending;
      button.disabled = false;
      // This event only requests a same-origin UI refresh, not a privileged action.
      document.dispatchEvent(new Event('tabfeed-queue-updated'));
    }
  });
})();
