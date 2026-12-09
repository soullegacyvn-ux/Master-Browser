const fs = require('node:fs');
const path = require('node:path');

const types = { mainFrame: 'main_frame', subFrame: 'sub_frame', xhr: 'xmlhttprequest', cspReport: 'csp_report' };
let compiledFilters;

function hostname(url) {
  try { return new URL(url).hostname; } catch { return ''; }
}

function loadFilters() {
  if (compiledFilters) return compiledFilters;
  try {
    const { FiltersEngine, Request } = require('@ghostery/adblocker');
    const rules = ['easylist.txt', 'easyprivacy.txt']
      .map((name) => fs.readFileSync(path.join(__dirname, 'filter-lists', name), 'utf8')).join('\n');
    compiledFilters = { engine: FiltersEngine.parse(rules, { loadExtendedSelectors: false }), Request };
  } catch (error) {
    console.error('Could not start ad blocking:', error.message);
  }
  return compiledFilters;
}

function createAdblock(browsing, { sourceURL }) {
  // Only the bundled rules are reused. Each partition has its own request hook and source lookup.
  const { engine, Request } = loadFilters() || {};
  if (engine) {
    browsing.webRequest.onBeforeRequest({ urls: ['http://*/*', 'https://*/*'] }, (details, callback) => {
      if (!details.webContentsId || details.resourceType === 'mainFrame') return callback({});
      try {
        const request = Request.fromRawDetails({
          url: details.url,
          sourceUrl: details.initiatorOrigin || details.referrer || sourceURL(details.webContentsId) || '',
          type: types[details.resourceType] || details.resourceType,
        });
        const result = engine.match(request);
        callback(result.match ? { cancel: true } : {});
      } catch {
        callback({});
      }
    });
  }
  return {
    available: !!engine,
    decorate(contents) {
      const url = contents.getURL();
      const host = hostname(url);
      if (!engine || !host) return;
      try {
        const request = Request.fromRawDetails({ url, type: 'main_frame' });
        const { styles } = engine.getCosmeticsFilters({
          url, hostname: host, domain: request.domain, getRulesFromDOM: false,
          getInjectionRules: false, getExtendedRules: false,
        });
        if (styles) contents.insertCSS(styles, { cssOrigin: 'user' }).catch(() => {});
      } catch {}
    },
    close() { if (engine) browsing.webRequest.onBeforeRequest(null); },
  };
}

module.exports = { createAdblock, hostname };
