const fs = require('node:fs');
const path = require('node:path');
const listPath = path.join(__dirname, 'filter-lists', 'easylist.txt');
const compiledPath = path.join(__dirname, 'filter-lists', 'easylist.bin');
const popupPath = path.join(__dirname, 'filter-lists', 'easylist-popup.bin');
const isPopupRule = (line) => !line.startsWith('!') && /\$(?:[^\r\n]*,)?popup(?:,|$)/.test(line);
const pageFilterConfig = { loadExtendedSelectors: false, loadCSPFilters: false };
const supportedTypes = new Set(['subFrame', 'stylesheet', 'script', 'image', 'font', 'object', 'xhr', 'ping', 'media', 'webSocket']);
const youtubeDomains = new Set(['www.youtube.com', 'youtube.com', 'm.youtube.com', 'music.youtube.com',
  'www.youtube-nocookie.com', 'youtube-nocookie.com']);

let popupRules;
let pageRules;

function compilePageRules(FiltersEngine) {
  const lines = fs.readFileSync(listPath, 'utf8').split(/\r?\n/);
  // This AnkerGames click-ad request can also be made without the blocked loader.
  lines.push('||luugy.com/5/$third-party,domain=ankergames.net');
  return FiltersEngine.parse(lines.filter((line) => !isPopupRule(line)).join('\n'), pageFilterConfig);
}

function compilePopupRules(FiltersEngine) {
  const lines = fs.readFileSync(listPath, 'utf8').split(/\r?\n/);
  const rules = [];
  for (const line of lines) {
    if (!isPopupRule(line)) continue;
    const separator = line.lastIndexOf('$');
    const options = line.slice(separator + 1).split(',');
    // The rule is being evaluated against a top-level popup, independently of site network traffic.
    const kept = options.filter((option) => option !== 'popup' && option !== 'subdocument' && option !== 'document');
    rules.push(line.slice(0, separator) + (kept.length ? '$' + kept.join(',') : ''));
  }
  return FiltersEngine.parse(rules.join('\n'), { loadExtendedSelectors: false });
}

function loadFilterEngine(FiltersEngine, file, compile) {
  if (fs.existsSync(file)) {
    try { return FiltersEngine.deserialize(fs.readFileSync(file)); } catch {}
  }
  return compile(FiltersEngine);
}

function getPageRules() {
  if (pageRules !== undefined) return pageRules;
  try {
    const { FiltersEngine, Request } = require('@ghostery/adblocker');
    pageRules = { engine: loadFilterEngine(FiltersEngine, compiledPath, compilePageRules), Request };
  } catch {
    pageRules = null;
  }
  return pageRules;
}

function getPopupRules() {
  if (popupRules !== undefined) return popupRules;
  try {
    const { FiltersEngine, Request } = require('@ghostery/adblocker');
    popupRules = { engine: loadFilterEngine(FiltersEngine, popupPath, compilePopupRules), Request };
  } catch {
    popupRules = null;
  }
  return popupRules;
}

function isAdvertisingPopup(url, sourceUrl) {
  if (!sourceUrl || !url || url === 'about:blank') return false;
  const rules = getPopupRules();
  if (!rules) return false;
  try {
    const request = rules.Request.fromRawDetails({ url, sourceUrl, type: 'other' });
    return rules.engine.match(request).match;
  } catch {
    return false;
  }
}

function isAdvertisingRequest(url, sourceUrl, type) {
  if (!sourceUrl || !supportedTypes.has(type)) return false;
  const rules = getPageRules();
  if (!rules) return false;
  try {
    return rules.engine.match(rules.Request.fromRawDetails({ url, sourceUrl, type })).match;
  } catch {
    return false;
  }
}

function cosmeticStyles(url, features) {
  const rules = getPageRules();
  if (!rules) return '';
  try {
    const { hostname, domain } = rules.Request.fromRawDetails({ url, type: 'mainFrame' });
    return rules.engine.getCosmeticsFilters({
      url, hostname, domain, ...features, getInjectionRules: false, getExtendedRules: false,
    }).styles;
  } catch {
    return '';
  }
}

function isYouTubeAdSurface(address) {
  try {
    const url = new URL(address);
    return url.protocol === 'https:' && !url.port && youtubeDomains.has(url.hostname);
  } catch {
    return false;
  }
}

if (require.main === module && process.argv[2] === '--compile') {
  const { FiltersEngine } = require('@ghostery/adblocker');
  fs.writeFileSync(compiledPath, compilePageRules(FiltersEngine).serialize());
  fs.writeFileSync(popupPath, compilePopupRules(FiltersEngine).serialize());
}

module.exports = { isAdvertisingPopup, isAdvertisingRequest, cosmeticStyles, isYouTubeAdSurface };
