// On-demand extraction only. Return inert text blocks, never page HTML.
(() => {
  const root = document.querySelector('article, main, [role="main"]');
  if (!root) return {url:location.href, blocks:[]};
  const blocks=[]; let remaining=100000;
  for (const el of root.querySelectorAll('h1,h2,h3,h4,p,li,pre,blockquote,table')) {
    if (el.closest('nav,aside,footer,form,[hidden],[aria-hidden="true"]') || el.parentElement?.closest('pre,table,li,blockquote')) continue;
    if (!el.getClientRects().length) continue;
    const text=(el.innerText||'').trim().slice(0,Math.min(remaining,12000));
    if (!text) continue;
    blocks.push({tag:el.tagName.toLowerCase(),text}); remaining-=text.length;
    if (remaining<=0 || blocks.length>=500) break;
  }
  return {url:location.href,blocks};
})();
