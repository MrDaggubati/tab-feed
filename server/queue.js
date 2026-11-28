/* Tab Feed reading queue. Rendered with a CSP hash; no external scripts. */
(() => {
  'use strict';
  const $ = id => document.getElementById(id);
  const search = $('search'), grid = document.querySelector('main');
  const groupFilter = $('group-filter'), sort = $('sort-links'), view = $('view-mode');
  const dialog = $('move-dialog');
  const preferenceKey = 'tabfeed.group-display.v1';
  const viewKey = 'tabfeed.link-display.v1';
  let selectedGroups = null; // null means all, including newly discovered groups.
  const groupOptions = $('group-options');
  let groups = [], modes = new Map(), layoutFrame = 0;
  let dragged = null, movingUrl = null, moving = false, refreshing = false;
  try {
    const saved = JSON.parse(localStorage.getItem(preferenceKey) || '{}') || {};
    modes = new Map(Object.entries(saved).filter(([, mode]) => ['collapsed', 'normal', 'maximized'].includes(mode)));
    view.value = localStorage.getItem(viewKey) === 'detailed' ? 'detailed' : 'compact';
  } catch (_) { /* browser storage may be disabled */ }

  function filtering() { return Boolean(search.value.trim() || selectedGroups !== null); }
  function syncGroupOptions() {
    const names = groups.map(group => group.dataset.name);
    const inputs = [...groupOptions.querySelectorAll('input')];
    if (JSON.stringify(inputs.map(input => input.value)) !== JSON.stringify(names)) {
      groupOptions.replaceChildren(...names.map(name => {
        const label = document.createElement('label');
        const input = document.createElement('input');
        input.type = 'checkbox'; input.value = name;
        const text = document.createElement('span'); text.textContent = name;
        label.append(input, text); return label;
      }));
    }
    for (const input of groupOptions.querySelectorAll('input')) {
      input.checked = selectedGroups === null || selectedGroups.has(input.value);
    }
    const count = names.filter(name => selectedGroups === null || selectedGroups.has(name)).length;
    $('group-filter-label').textContent = selectedGroups === null ? 'All groups' : `${count} of ${names.length} groups`;
  }
  function setGroupSelection(selection) {
    selectedGroups = selection;
    syncGroupOptions(); filter();
  }
  function modeFor(group) {
    return modes.get(group.dataset.name) || (groups.length > 8 && !grid.classList.contains('single-group') ? 'collapsed' : 'normal');
  }
  function renderMode(group) {
    const saved = modeFor(group);
    const mode = (search.value.trim() || (grid.classList.contains('single-group') && !modes.has(group.dataset.name))) && saved === 'collapsed' ? 'normal' : saved;
    group.classList.toggle('collapsed', mode === 'collapsed');
    group.classList.toggle('expanded', mode === 'maximized');
    const collapse = group.querySelector('.collapse-group');
    collapse.setAttribute('aria-expanded', String(mode !== 'collapsed'));
    collapse.querySelector('.chevron').textContent = mode === 'collapsed' ? '▸' : '▾';
    const expand = group.querySelector('.expand');
    expand.setAttribute('aria-pressed', String(mode === 'maximized'));
    const label = mode === 'maximized' ? 'Restore group' : 'Maximize group';
    expand.setAttribute('aria-label', label);
    expand.title = label;
    expand.textContent = mode === 'maximized' ? '↙' : '↗';
    scheduleLayout();
  }
  // Measured row spans retain independent card heights on responsive grids.
  function layout() {
    layoutFrame = 0;
    grid.classList.add('packed');
    for (const group of groups) {
      if (!group.hidden) {
        const span = 'span ' + (Math.ceil(group.getBoundingClientRect().height) + 14);
        if (group.style.gridRowEnd !== span) group.style.gridRowEnd = span;
      }
    }
  }
  function scheduleLayout() {
    if (!layoutFrame) layoutFrame = requestAnimationFrame(layout);
  }
  const observer = new ResizeObserver(scheduleLayout);
  function saveModes() {
    try { localStorage.setItem(preferenceKey, JSON.stringify(Object.fromEntries(modes))); } catch (_) {}
  }
  function setMode(group, mode) {
    modes.set(group.dataset.name, mode);
    renderMode(group);
    saveModes();
  }
  function setAll(mode) {
    groups.forEach(group => { modes.set(group.dataset.name, mode); renderMode(group); });
    saveModes();
  }
  const expandedPatterns = new Set();
  function clearCollections(list) {
    list.querySelectorAll('.recurring-summary').forEach(row => row.remove());
    for (const row of list.children) row.classList.remove('recurring-hidden', 'recurring-member');
  }
  function renderCollections(group) {
    const list = group.querySelector('ul');
    const rows = [...list.children];
    const patterns = new Map();
    for (const row of rows) {
      if (row.hidden || !row.dataset.pattern) continue;
      if (!patterns.has(row.dataset.pattern)) patterns.set(row.dataset.pattern, []);
      patterns.get(row.dataset.pattern).push(row);
    }
    for (const [pattern, members] of patterns) {
      if (members.length < 3) continue;
      const key = JSON.stringify([group.dataset.name, pattern]);
      const summary = document.createElement('li');
      summary.className = 'recurring-summary';
      const button = document.createElement('button');
      button.type = 'button'; button.className = 'recurring-toggle';
      const render = () => {
        const open = expandedPatterns.has(key) || Boolean(search.value.trim());
        button.textContent = `${open ? '▾' : '▸'} ${members.length} related links · ${pattern}`;
        button.setAttribute('aria-expanded', String(open));
        for (const row of members) {
          row.classList.add('recurring-member');
          row.classList.toggle('recurring-hidden', !open);
        }
        scheduleLayout();
      };
      button.addEventListener('click', () => {
        if (search.value.trim()) return;
        if (expandedPatterns.has(key)) expandedPatterns.delete(key); else expandedPatterns.add(key);
        render();
      });
      button.disabled = Boolean(search.value.trim());
      summary.append(button);
      members[0].before(summary);
      let previous = summary;
      for (const row of members) { previous.after(row); previous = row; }
      render();
    }
  }
  function sortRows(resetScroll = false) {
    for (const group of groups) {
      const list = group.querySelector('ul');
      clearCollections(list);
      const rows = [...list.children];
      rows.sort((a, b) => sort.value === 'title'
        ? a.querySelector('.link-title').textContent.localeCompare(b.querySelector('.link-title').textContent)
        : Number(a.dataset.order) - Number(b.dataset.order));
      rows.forEach(row => list.appendChild(row));
      if (resetScroll) list.scrollTop = 0;
    }
    scheduleLayout();
  }
  function filter() {
    const terms = search.value.toLowerCase().trim().split(/\s+/).filter(Boolean);
    let total = 0;
    for (const group of groups) {
      const list = group.querySelector('ul');
      clearCollections(list);
      const rows = [...list.children];
      rows.sort((a, b) => sort.value === 'title'
        ? a.querySelector('.link-title').textContent.localeCompare(b.querySelector('.link-title').textContent)
        : Number(a.dataset.order) - Number(b.dataset.order));
      rows.forEach(row => list.appendChild(row));
      let count = 0;
      for (const row of group.querySelectorAll('li')) {
        const haystack = [row.querySelector('.link-title').textContent, row.querySelector('small').textContent,
          row.querySelector('.description')?.textContent || '', row.querySelector('.rich-metadata')?.textContent || '', group.dataset.name].join(' ').toLowerCase();
        row.hidden = (selectedGroups !== null && !selectedGroups.has(group.dataset.name)) || !terms.every(term => haystack.includes(term));
        if (!row.hidden) count++;
      }
      group.hidden = count === 0;
      renderMode(group);
      group.querySelector('.collapse-group').disabled = Boolean(search.value.trim());
      group.querySelector('.visible-count').textContent = count + ' shown';
      total += count;
      renderCollections(group);
    }
    grid.classList.toggle('single-group', groups.filter(group => !group.hidden).length === 1);
    groups.forEach(renderMode);
    $('collapse-all').disabled = Boolean(search.value.trim());
    $('matches').textContent = total + ' matching links';
    $('empty-search').hidden = total !== 0 || !groups.length;
    $('empty-queue').hidden = groups.length !== 0;
    document.querySelectorAll('form.bulk button').forEach(button => {
      button.disabled = filtering() || button.closest('section')?.dataset.protected === 'true' || !button.form.querySelector('input[name=url]');
    });
    scheduleLayout();
  }
  function applyView() {
    document.body.classList.toggle('detailed', view.value === 'detailed');
    try { localStorage.setItem(viewKey, view.value); } catch (_) {}
    scheduleLayout();
  }
  function rowUrl(row) { return row?.querySelector('input[name=url]')?.value || ''; }
  function bindBulk(form) {
    form.addEventListener('submit', event => {
      if (filtering() || form.closest('section')?.dataset.protected === 'true') { event.preventDefault(); return; }
      const count = form.querySelectorAll('input[name=url]').length;
      const scope = form.closest('section') ? ' in this group' : ' across unprotected groups';
      const close = ' Protected groups are skipped. With extension 1.9+, matching unpinned tabs may close.';
      if (!count || !confirm('Burn all ' + count + ' links' + scope + '? They will disappear from the reading queue and RSS feeds.' + close)) event.preventDefault();
    });
  }
  function bindGroups() {
    observer.disconnect();
    groups = [...grid.querySelectorAll(':scope > section')];
    observer.observe(grid);
    bindBulk($('burn-all-form'));
    for (const group of groups) {
      observer.observe(group);
      const list = group.querySelector('ul');
      [...list.children].forEach((row, index) => { row.dataset.order = index; });
      group.querySelector('.collapse-group').addEventListener('click', () => {
        if (!search.value.trim()) setMode(group, modeFor(group) === 'collapsed' ? 'normal' : 'collapsed');
      });
      group.querySelector('.expand').addEventListener('click', () => {
        setMode(group, modeFor(group) === 'maximized' ? 'normal' : 'maximized');
      });
      bindBulk(group.querySelector('form.bulk'));
      group.querySelector('form.protect-group').addEventListener('submit', event => {
        if (group.dataset.protected === 'true' && !confirm('Remove bulk Burn protection from this group?')) event.preventDefault();
      });
      group.querySelectorAll('.move-link').forEach(button => button.addEventListener('click', () => openMove(button.closest('li'))));
      group.querySelectorAll('.drag-handle').forEach(handle => {
        handle.addEventListener('dragstart', event => {
          const url = rowUrl(handle.closest('li'));
          if (!url || moving || dialog.open || !event.dataTransfer) { event.preventDefault(); return; }
          dragged = {url, group: group.dataset.name};
          // Firefox requires drag data; do not transfer the saved URL to other sites.
          event.dataTransfer.setData('text/plain', 'Tab Feed link');
          event.dataTransfer.effectAllowed = 'move';
          handle.closest('li').classList.add('dragging');
        });
        handle.addEventListener('dragend', clearDrag);
      });
      group.addEventListener('dragover', event => {
        if (!dragged || dragged.group === group.dataset.name || moving) return;
        event.preventDefault();
        event.dataTransfer.dropEffect = 'move';
        group.classList.add('drop-target');
      });
      group.addEventListener('dragleave', event => {
        if (!group.contains(event.relatedTarget)) group.classList.remove('drop-target');
      });
      group.addEventListener('drop', event => {
        if (!dragged || dragged.group === group.dataset.name || moving) return;
        event.preventDefault();
        const url = dragged.url;
        clearDrag();
        void moveLink(url, group.dataset.name);
      });
    }
  }
  function clearDrag() {
    dragged = null;
    grid.querySelectorAll('.drop-target,.dragging').forEach(el => el.classList.remove('drop-target', 'dragging'));
  }
  function openMove(row) {
    if (moving) return;
    movingUrl = rowUrl(row);
    if (!movingUrl) return;
    $('move-link-title').textContent = row.querySelector('.link-title').textContent;
    const target = $('move-target');
    target.replaceChildren(new Option('Choose a group…', ''));
    const name = row.closest('section').dataset.name;
    for (const group of groups) target.add(new Option(group.dataset.name, group.dataset.name));
    target.value = name;
    $('move-new').value = '';
    $('move-error').textContent = '';
    dialog.showModal();
    target.focus();
  }
  function endpoint(path) {
    const url = new URL(path, location.origin);
    const credential = new URL(location.href).searchParams.get('token');
    if (credential !== null) url.searchParams.set('token', credential);
    return url;
  }
  async function request(url, options = {}) {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 10000);
    try {
      const response = await fetch(url, {cache: 'no-store', credentials: 'same-origin',
        referrerPolicy: 'no-referrer', redirect: 'error', ...options, signal: controller.signal});
      if (!response.ok) throw new Error('HTTP ' + response.status);
      // Consume the response while the timeout is still active.
      return options.headers?.Accept === 'application/json' ? await response.json() : await response.text();
    } finally { clearTimeout(timeout); }
  }
  async function moveLink(url, group, automatic = false) {
    if (moving || !url) return;
    moving = true;
    const form = $('move-form');
    form.querySelectorAll('button, input, select').forEach(el => { el.disabled = true; });
    $('move-error').textContent = '';
    $('action-status').textContent = 'Moving link…';
    let changed = false;
    try {
      const fields = new URLSearchParams({url, csrf: document.querySelector('meta[name=tabfeed-csrf]').content});
      if (automatic) fields.set('automatic', '1');
      else fields.set('group', group);
      const result = await request(endpoint('/move'), {method: 'POST', headers: {Accept: 'application/json'}, body: fields});
      if (!result?.ok || !Array.isArray(result.moved)) throw new Error('Invalid acknowledgement');
      changed = true;
      if (dialog.open) dialog.close();
      $('action-status').textContent = result.moved.length
        ? (automatic ? 'Automatic grouping restored.' : 'Moved to ' + group + '.')
        : 'No group change was needed.';
    } catch (error) {
      const message = 'Move not confirmed. ' + (error.message === 'HTTP 403' ? 'Refresh the queue and retry.' : 'Check the server and retry.');
      $('action-status').textContent = message;
      $('move-error').textContent = message;
    } finally {
      moving = false;
      form.querySelectorAll('button, input, select').forEach(el => { el.disabled = false; });
    }
    if (changed) {
      if (!automatic && selectedGroups !== null) selectedGroups.add(group);
      await refreshQueue(true);
    }
  }
  $('move-form').addEventListener('submit', event => {
    event.preventDefault();
    const group = $('move-new').value.trim() || $('move-target').value;
    if (!group) { $('move-error').textContent = 'Choose or enter a group.'; return; }
    void moveLink(movingUrl, group);
  });
  $('move-auto').addEventListener('click', () => void moveLink(movingUrl, '', true));
  $('move-cancel').addEventListener('click', () => { if (!moving) dialog.close(); });
  dialog.addEventListener('cancel', event => { if (moving) event.preventDefault(); });
  dialog.addEventListener('close', () => { movingUrl = null; });

  function focusState() {
    const active = document.activeElement;
    const group = active?.closest('main > section');
    if (!group) return null;
    const row = active.closest('li');
    const controls = ['.move-link', '.burn-one', 'a[data-tabfeed-revisit]', '.collapse-group', '.expand', 'form.bulk button', 'ul'];
    return {group: group.dataset.name, url: rowUrl(row), control: controls.find(selector => active.matches(selector))};
  }
  function restoreFocus(state) {
    if (!state?.control) return;
    const group = groups.find(g => g.dataset.name === state.group && !g.hidden);
    const row = state.url && group ? [...group.querySelectorAll('li')].find(li => rowUrl(li) === state.url && !li.hidden) : null;
    const control = (state.url ? row : group)?.querySelector(state.control);
    const target = control || group?.querySelector('.collapse-group') || search;
    target.focus({preventScroll: true});
  }
  function busy() {
    return Boolean(dialog.open || dragged || moving || document.documentElement.dataset.tabfeedBurnPending || document.documentElement.dataset.tabfeedWorkspacePending);
  }
  async function refreshQueue(force = false) {
    if (refreshing || busy() || (!force && document.visibilityState !== 'visible')) return;
    refreshing = true;
    try {
      const version = await request(endpoint('/revision'), {headers: {Accept: 'application/json'}});
      if (typeof version?.revision !== 'string') throw new Error('Invalid revision');
      $('live-status').textContent = 'Live updates';
      if (version.revision === grid.dataset.revision && !force) return;
      const html = await request(endpoint('/queue'));
      const incoming = new DOMParser().parseFromString(html, 'text/html');
      const next = incoming.querySelector('main[data-revision]');
      const nextForm = incoming.getElementById('burn-all-form');
      const nextFilter = incoming.getElementById('group-filter');
      const nextCount = incoming.getElementById('queue-count');
      const nextCsrf = incoming.querySelector('meta[name=tabfeed-csrf]');
      if (!next || !nextForm || !nextFilter || !nextCount || !nextCsrf) throw new Error('Invalid queue');
      // A user may have started dragging or opened the move dialog during the fetch.
      if (busy() || (!force && document.visibilityState !== 'visible')) return;
      const oldFocus = focusState();
      
      const scrolls = new Map(groups.map(group => [group.dataset.name, group.querySelector('ul').scrollTop]));
      const pageY = window.scrollY, pageX = window.scrollX;
      grid.replaceChildren(...next.children);
      grid.dataset.revision = next.dataset.revision;
      $('burn-all-form').replaceWith(nextForm);
      $('queue-count').textContent = nextCount.textContent;
      document.querySelector('meta[name=tabfeed-csrf]').content = nextCsrf.content;
      bindGroups();
      syncGroupOptions();
      sortRows();
      filter();
      restoreFocus(oldFocus);
      requestAnimationFrame(() => {
        for (const group of groups) group.querySelector('ul').scrollTop = scrolls.get(group.dataset.name) || 0;
        window.scrollTo(pageX, pageY);
      });
    } catch (error) {
      $('live-status').textContent = error.message === 'HTTP 403' ? 'Access denied — reopen queue' : 'Live update unavailable — retrying';
    } finally { refreshing = false; }
  }

  $('collapse-all').addEventListener('click', () => setAll('collapsed'));
  $('expand-all').addEventListener('click', () => setAll('normal'));
  search.addEventListener('input', filter);
  groupOptions.addEventListener('change', event => {
    if (!event.target.matches('input[type=checkbox]')) return;
    const checked = [...groupOptions.querySelectorAll('input:checked')].map(input => input.value);
    setGroupSelection(checked.length === groups.length ? null : new Set(checked));
  });
  $('groups-all').addEventListener('click', () => setGroupSelection(null));
  $('groups-none').addEventListener('click', () => setGroupSelection(new Set()));
  document.addEventListener('click', event => {
    if (!groupFilter.contains(event.target)) groupFilter.open = false;
  });
  groupFilter.addEventListener('keydown', event => {
    if (event.key === 'Escape') { groupFilter.open = false; $('group-filter-label').focus(); }
  });
  sort.addEventListener('change', () => { sortRows(true); filter(); });
  view.addEventListener('change', applyView);
  $('clear-filters').addEventListener('click', () => {
    search.value = ''; setGroupSelection(null); sort.value = 'recent'; sortRows(true); filter(); search.focus();
  });
  document.addEventListener('keydown', event => {
    if (dialog.open) return;
    if (event.key === '/' && !event.ctrlKey && !event.metaKey && !event.altKey && !['INPUT', 'SELECT', 'TEXTAREA'].includes(event.target.tagName)) {
      event.preventDefault(); search.focus();
    }
    if (event.key === 'Escape' && event.target === search) { search.value = ''; filter(); }
  });
  // The extension can request a same-origin refresh after a successful burn.
  // This event cannot invoke any privileged browser action.
  document.addEventListener('tabfeed-queue-updated', () => void refreshQueue(true));
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') void refreshQueue(); });
  bindGroups();
  syncGroupOptions();
  applyView();
  filter();
  setInterval(() => void refreshQueue(), 2000);
})();
