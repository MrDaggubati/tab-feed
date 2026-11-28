// Run only in the top frame of an opted-in, non-private HTTP(S) tab.
(() => {
  const content = selector => document.querySelector(selector)?.getAttribute('content')?.trim() || '';
  const description = content('meta[name="description" i]') ||
    content('meta[property="og:description" i]') || content('meta[name="twitter:description" i]');
  return {url: location.href, description: description.replace(/\s+/g, ' ').slice(0, 1000)};
})();
