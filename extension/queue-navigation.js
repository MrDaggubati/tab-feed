// Injected only into authenticated queue pages on the configured server.
// This isolated content script exposes no page-to-extension message bridge.
(async () => {
  if (globalThis.tabFeedNavigationInstalled) return;
  globalThis.tabFeedNavigationInstalled = true;
  try {
    const response = await browser.runtime.sendMessage({type: 'tabfeed-queue-ready'});
    if (!response?.ok) { globalThis.tabFeedNavigationInstalled = false; return; }
  } catch (_) { globalThis.tabFeedNavigationInstalled = false; return; }
  document.addEventListener('click', async event => {
    if (!event.isTrusted || event.defaultPrevented || event.button !== 0 ||
        event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
    const link = event.target.closest?.('a[data-tabfeed-revisit]');
    if (!link || !['http:', 'https:'].includes(link.protocol)) return;
    event.preventDefault();
    try {
      const result = await browser.runtime.sendMessage({type: 'tabfeed-revisit', url: link.href});
      if (result?.ok) return;
    } catch (_) { /* an extension reload or revoked permission can interrupt navigation */ }
    // Do not create duplicates on uncertain failure. The user can explicitly open a new tab.
    alert('Tab Feed could not switch tabs. Refresh the queue or use Ctrl-click to open the link in a new tab.');
  });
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
    if (form.method.toLowerCase() !== 'post' || action.origin !== page.origin || action.pathname !== '/read' ||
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
      const result = await browser.runtime.sendMessage({type: 'tabfeed-burn', urls, csrf});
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
