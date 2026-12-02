/* Tab Feed reading queue. Rendered with a CSP hash; no external scripts. */
(() => {
  'use strict';
  const $ = id => document.getElementById(id);
  const search = $('search'), grid = document.querySelector('main');
  const groupFilter = $('group-filter'), sort = $('sort-links'), view = $('view-mode');
  const dialog = $('move-dialog'), groupLayout = $('group-layout');
  const layoutKey = 'tabfeed.group-layout.v1';
  const preferenceKey = 'tabfeed.group-display.v1';
  const viewKey = 'tabfeed.link-display.v1';
  let selectedGroups = null; // null means all, including newly discovered groups.
  const groupOptions = $('group-options');
  let groups = [], modes = new Map(), layoutFrame = 0;
  let dragged = null, movingUrl = null, moving = false, refreshing = false;
  try {
    const saved = JSON.parse(localStorage.getItem(preferenceKey) || '{}') || {};
    modes = new Map(Object.entries(saved).filter(([, mode]) => ['collapsed', 'normal', 'maximized'].includes(mode)));
    const previous = localStorage.getItem(viewKey);
    view.value = previous === 'vertical' ? 'magazine' : ['detailed','magazine'].includes(previous) ? previous : 'compact';
    groupLayout.value = localStorage.getItem(layoutKey) || (previous === 'vertical' ? 'vertical' : 'grid');
  } catch (_) { /* browser storage may be disabled */ }

  const paths = {
    shield:'M12 22s8-4 8-11V5l-8-3-8 3v6c0 7 8 11 8 11Z', check:'m9 12 2 2 4-4', bookmark:'M6 4h12v17l-6-4-6 4Z', rss:'M4 11a9 9 0 0 1 9 9M4 4a16 16 0 0 1 16 16M5 19h.01', move:'M3 7h7l2 2h9v11H3ZM12 13h6m-3-3 3 3-3 3', pencil:'m4 16 12-12 4 4L8 20H4Z', maximize:'M8 3H3v5m13-5h5v5M3 16v5h5m13-5v5h-5', flame:'M12 22c-5 0-8-4-7-8 1-3 4-5 5-10 5 3 8 7 8 11 0 4-2 7-6 7Z', plus:'M12 5v14M5 12h14', capture:'M20 11a8 8 0 1 0-2 7M20 4v7h-7', settings:'M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8ZM12 2v3m0 14v3M2 12h3m14 0h3M5 5l2 2m10 10 2 2M5 19l2-2M17 7l2-2', grid:'M3 3h7v7H3ZM14 3h7v7h-7ZM3 14h7v7H3ZM14 14h7v7h-7Z', vertical:'M3 3h18v7H3ZM3 14h18v7H3Z', compact:'M4 6h16M4 12h16M4 18h16', detailed:'M4 5h16M4 9h10M4 15h16M4 19h10', magazine:'M3 4h18v16H3ZM7 8h5v5H7Zm8 0h3m-3 5h3M7 16h11', collapse:'m6 5 6 6 6-6M6 19l6-6 6 6', expand:'m6 10 6-6 6 6M6 14l6 6 6-6', close:'m6 6 12 12M18 6 6 18', ungroup:'M3 3h7v7H3ZM14 14h7v7h-7ZM14 3h7v7M3 14v7h7'
  };
  function iconButton(b, name, label, active) {
    const svg=document.createElementNS('http://www.w3.org/2000/svg','svg');
    svg.setAttribute('viewBox','0 0 24 24');svg.setAttribute('aria-hidden','true');
    for(const d of [paths[name], ...(active && ['shield','bookmark'].includes(name)?[paths.check]:[])]){const p=document.createElementNS(svg.namespaceURI,'path');p.setAttribute('d',d);svg.append(p);}
    b.replaceChildren(svg);b.classList.add('icon-action');b.title=label;b.setAttribute('aria-label',label);
    if(active!==undefined)b.setAttribute('aria-pressed',String(active));
  }
  function decorate(root) {
    for(const b of root.querySelectorAll('button:not(.icon-action)')) {
      const t=b.textContent.trim();let name,label=t,active;
      if(b.matches('.protect-group button')){name='shield';active=b.closest('section')?.dataset.protected==='true';label=active?'Unprotect group':'Protect group';}
      else if(b.dataset.promote==='toggleProtect'){name='shield';active=t==='Unprotect';}
      else if(b.dataset.promote==='toggleSave'){name='bookmark';active=t==='Unsave';}
      else if(b.matches('.move-link')){name='move';label='Move link to group';}
      else if(b.matches('.burn')){name='flame';label=b.title||t;}
      else if(b.matches('.expand')){name='maximize';label='Maximize group';}
      else if(b.dataset.workspace?.startsWith('close')){name='close';label=b.title||'Close tabs';}
      else if(b.dataset.workspace?.startsWith('ungroup')){name='ungroup';label=b.title||'Ungroup tabs';}
      else if(t==='Rename')name='pencil';else if(t.startsWith('RSS ')||t==='Manage RSS'){name='rss';active=t==='RSS on';label=t==='Manage RSS'?t:'Manage '+t;}
      else if(t==='Add URL')name='plus';else if(t==='Capture open tabs')name='capture';else if(t==='Settings')name='settings';
      if(name)iconButton(b,name,label,active);
    }
  }
  // One reader, moved into the selected card on narrow screens.
  const reader=document.createElement('aside');reader.className='inline-reader';reader.hidden=true;
  const readerShell=document.createElement('div');readerShell.className='reader-shell';grid.before(readerShell);readerShell.append(grid,reader);
  let readerUrl=null;
  const narrow=matchMedia('(max-width: 760px)');
  function closeReader(){readerUrl=null;reader.replaceChildren();delete reader.dataset.url;reader.hidden=true;readerShell.classList.remove('reading');readerShell.append(reader);}
  function renderReader(){
    if(!readerUrl)return;
    const row=[...grid.querySelectorAll('li')].find(r=>r.querySelector('input[name=url]')?.value===readerUrl);
    if(!row||row.hidden){closeReader();return;}
    if(reader.dataset.url!==readerUrl){
    reader.dataset.url=readerUrl;
    const close=document.createElement('button');close.type='button';iconButton(close,'close','Close reader');close.onclick=closeReader;
    const heading=document.createElement('div');heading.className='reader-heading';heading.append('Reader',close);
    const content=row.querySelector('.link-content').cloneNode(true);
    const image=row.querySelector('.article-preview')?.cloneNode(true);
    const note=document.createElement('p');note.className='meta';note.textContent='Captured metadata · Open the title for the original page.';
    const body=document.createElement('div');body.className='reader-body';body.textContent='Select Read inline to extract the article from an open page.';
    reader.replaceChildren(heading,...(image?[image]:[]),content,note,body);
    }
    reader.hidden=false;readerShell.classList.toggle('reading',!narrow.matches);
    if(narrow.matches)row.append(reader);else readerShell.append(reader);
  }
  narrow.addEventListener('change',renderReader);
  function readerButtons(){for(const row of grid.querySelectorAll('li')){
    const actions=row.querySelector('.row-actions');if(!actions||actions.querySelector('.read-inline'))continue;
    const b=document.createElement('button');b.type='button';b.className='read-inline';iconButton(b,'magazine','Read inline');
    b.onclick=()=>{const url=row.querySelector('input[name=url]')?.value;if(readerUrl===url)closeReader();else{readerUrl=url;renderReader();}};actions.prepend(b);
  }renderReader();}
  const hero=document.querySelector('.lifecycle-hero');const toolbar=document.querySelector('.toolbar');const left=document.createElement('div'),right=document.createElement('div');left.className='header-left';right.className='header-right';left.append(toolbar.querySelector('h1'),$('queue-count'));right.append(...toolbar.children);toolbar.append(left,hero,right);
  const headerObserver=new MutationObserver(()=>{for(const child of [...toolbar.children])if(![left,hero,right].includes(child))right.append(child);});headerObserver.observe(toolbar,{childList:true});
  const selectors=[];
  for(const [select,choices] of [[groupLayout,['grid','vertical']],[view,['compact','detailed','magazine']]]){
    const bar=document.createElement('span');bar.className='icon-selector';bar.setAttribute('role','group');bar.setAttribute('aria-label',select===view?'Entry presentation':'Group layout');
    for(const value of choices){const b=document.createElement('button');b.type='button';iconButton(b,value,value,select.value===value);b.onclick=()=>{select.value=value;applyView();};bar.append(b);selectors.push([select,value,b]);}
    select.hidden=true;select.after(bar);
  }
  const collapseAll=$('collapse-all');$('expand-all').hidden=true;
  function updateCollapse(){const all=groups.length>0&&groups.every(g=>modeFor(g)==='collapsed');iconButton(collapseAll,all?'expand':'collapse',all?'Expand all groups':'Collapse all groups');}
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
    iconButton(expand,'maximize',label,mode === 'maximized');
    scheduleLayout();
  }
  // Measured row spans retain independent card heights on responsive grids.
  function layout() {
    layoutFrame = 0;
    if (groupLayout.value === 'vertical') {
      grid.classList.remove('packed');
      for (const group of groups) group.style.gridRowEnd = '';
      return;
    }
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
    updateCollapse();
  }
  function setAll(mode) {
    groups.forEach(group => { modes.set(group.dataset.name, mode); renderMode(group); });
    saveModes();
    updateCollapse();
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
      group.hidden = count === 0 && group.dataset.name !== 'category_stream';
      renderMode(group);
      group.querySelector('.collapse-group').disabled = Boolean(search.value.trim());
      group.querySelector('.visible-count').textContent = count + ' shown';
      total += count;
      renderCollections(group);
    }
    grid.classList.toggle('single-group', groups.filter(group => !group.hidden).length === 1);
    groups.forEach(renderMode);
    decorate(grid);readerButtons();updateCollapse();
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
    document.body.classList.toggle('detailed', view.value !== 'compact');
    document.body.classList.toggle('magazine', view.value === 'magazine');
    document.body.classList.toggle('vertical', groupLayout.value === 'vertical');
    try { localStorage.setItem(viewKey, view.value); localStorage.setItem(layoutKey, groupLayout.value); } catch (_) {}
    for(const [select,value,b] of selectors)b.setAttribute("aria-pressed",String(select.value===value));
    scheduleLayout();
  }
  async function rssMenu(group,enabled){
    const d=document.createElement('dialog');const title=document.createElement('h2');title.textContent='RSS: '+(group==='@aggregate'?'All groups':group==='category_stream'?'Stream':group);d.append(title);
    const add=(label,fn)=>{const b=document.createElement('button');b.type='button';b.textContent=label;b.onclick=fn;d.append(b);};
    add(enabled?'Disable RSS':'Enable RSS',async()=>{try{const body=new URLSearchParams({group,enabled:enabled?'0':'1',csrf:document.querySelector('meta[name=tabfeed-csrf]').content});const r=await request(endpoint('/rss-policy'),{method:'POST',headers:{Accept:'application/json'},body});if(!r.ok)throw Error('Not confirmed');d.close();await refreshQueue(true);}catch(e){$('action-status').textContent=e.message;}});
    if(typeof window.tabfeedLocalRequest==='function')add('Export RSS XML',async()=>{try{await window.tabfeedExportRSS(group);}catch(e){$('action-status').textContent=e.message;}});
    else {const slug=group.toLowerCase().replace(/[^a-z0-9]+/g,'-').replace(/^-|-$/g,'')||'other';const url=endpoint(group==='@aggregate'?'/feed.xml':'/feed/'+slug+'.xml');add('Copy feed URL',()=>navigator.clipboard.writeText(url.href).catch(e=>{$('action-status').textContent=e.message;}));}
    add('Close',()=>d.close());d.onclose=()=>d.remove();document.body.append(d);d.showModal();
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
      group.querySelector('.group').addEventListener('click', event => {
        const control = event.target.closest('button, a, input, select, textarea, label, form');
        if (control && !control.closest('.collapse-group')) return;
        if (!search.value.trim()) setMode(group, modeFor(group) === 'collapsed' ? 'normal' : 'collapsed');
      });
      group.querySelector('.expand').addEventListener('click', () => {
        setMode(group, modeFor(group) === 'maximized' ? 'normal' : 'maximized');
      });
      const rename = document.createElement('button');
      rename.type = 'button'; rename.textContent = 'Rename';
      rename.addEventListener('click', async () => {
        const name = prompt('Rename Tab Feed group', group.dataset.name)?.trim();
        if (!name || name === group.dataset.name) return;
        try {
          const body = new URLSearchParams({group:group.dataset.name,name,csrf:document.querySelector('meta[name=tabfeed-csrf]').content});
          const result = await request(endpoint('/rename-group'), {method:'POST',headers:{Accept:'application/json'},body});
          if (!result?.ok) throw Error('Rename not confirmed');
          if (selectedGroups !== null && selectedGroups.delete(group.dataset.name)) selectedGroups.add(name);
          $('action-status').textContent = 'Group renamed.';
          await refreshQueue(true);
        } catch(e) { $('action-status').textContent = 'Rename failed: '+e.message; }
      });
      if(group.dataset.name!=='category_stream')group.querySelector('.group-tools').prepend(rename);
      const rss=document.createElement('button');rss.type='button';rss.textContent=group.dataset.rss==='false'?'RSS off':'RSS on';rss.onclick=()=>rssMenu(group.dataset.name,group.dataset.rss!=='false');group.querySelector('.group-tools').prepend(rss);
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
    for (const group of groups) target.add(new Option(group.dataset.name === 'category_stream' ? 'Stream' : group.dataset.name, group.dataset.name));
    target.value = name;
    $('move-new').value = '';
    $('move-error').textContent = '';
    dialog.showModal();
    target.focus();
  }
  function endpoint(path) {
    const url = new URL(path, location.href);
    const credential = new URL(location.href).searchParams.get('token');
    if (credential !== null) url.searchParams.set('token', credential);
    return url;
  }
  async function request(url, options = {}) {
    if (typeof window.tabfeedLocalRequest === "function") return window.tabfeedLocalRequest(url.pathname, options);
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
      $('live-status').textContent = 'Live updates';if(!window.tabfeedLocalRequest)$('browser-connection').textContent='🖥 Server · ●';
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
      grid.dataset.revision = next.dataset.revision;grid.dataset.rss=next.dataset.rss;
      $('burn-all-form').replaceWith(nextForm);decorate(nextForm.parentElement);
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
      if(!window.tabfeedLocalRequest)$('browser-connection').textContent='🖥 Server · offline';
      $('live-status').textContent = error.message === 'HTTP 403' ? 'Access denied — reopen queue' : 'Live update unavailable — retrying';
    } finally { refreshing = false; }
  }

  if (typeof window.tabfeedLocalRequest !== 'function') {
    const add = document.createElement('button');add.type='button';add.textContent='Add URL';
    add.onclick=async()=>{
      const url=prompt('URL to save')?.trim();if(!url)return;
      try{const body=new URLSearchParams({url,csrf:document.querySelector('meta[name=tabfeed-csrf]').content});
        const result=await request(endpoint('/add-url'),{method:'POST',headers:{Accept:'application/json'},body});
        if(!result?.ok)throw Error('Save not confirmed');$('action-status').textContent='URL saved.';await refreshQueue(true);
      }catch(e){$('action-status').textContent='Save failed: '+e.message;}
    };document.querySelector('.toolbar').append(add);
  }
  const rssAll=document.createElement('button');rssAll.type='button';rssAll.textContent='Manage RSS';rssAll.onclick=()=>rssMenu('@aggregate',grid.dataset.rss!=='false');document.querySelector('.toolbar').append(rssAll);
  collapseAll.addEventListener('click', () => {setAll(groups.every(g=>modeFor(g)==='collapsed')?'normal':'collapsed');updateCollapse();});
  decorate(document.querySelector('.toolbar'));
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
  groupLayout.addEventListener('change', applyView);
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
