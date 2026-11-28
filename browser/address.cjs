function webURL(value) {
  try {
    const url = new URL(value);
    if (['http:', 'https:'].includes(url.protocol) && !url.username && !url.password) {
      return url.href;
    }
  } catch {}
  return null;
}

const searchEngines = Object.freeze({
  google: 'https://www.google.com/search?q=',
  duckduckgo: 'https://duckduckgo.com/?q=',
  bing: 'https://www.bing.com/search?q=',
  coccoc: 'https://coccoc.com/search?query=',
});

function resolveAddress(value, engine = 'google') {
  const input = value.trim();
  if (!input) return null;
  if (/^https?:/i.test(input)) return webURL(input);
  const host = /^(?:localhost|\[[\da-f:]+\]|[^\s/:]+\.[^\s/:]+)(?::\d+)?(?:[/?#][^\s]*)?$/i;
  if (host.test(input)) {
    const protocol = /^(?:localhost|127\.|\[::1\])(?=[:/?#]|\d|$)/i.test(input) ? 'http:' : 'https:';
    return webURL(protocol + '//' + input);
  }
  if (/^[a-z][\w+.-]*:/i.test(input)) return null;
  const base = Object.hasOwn(searchEngines, engine) ? searchEngines[engine] : searchEngines.google;
  return base + encodeURIComponent(input);
}

module.exports = { webURL, resolveAddress, searchEngines };
