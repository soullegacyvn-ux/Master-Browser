const fs = require('node:fs');
const path = require('node:path');

let popupRules;

function getPopupRules() {
  if (popupRules !== undefined) return popupRules;
  try {
    const { FiltersEngine, Request } = require('@ghostery/adblocker');
    const lines = fs.readFileSync(path.join(__dirname, 'filter-lists', 'easylist.txt'), 'utf8').split(/\r?\n/);
    const rules = [];
    for (const line of lines) {
      if (!line || line.startsWith('!') || !/,(?:popup)(?:,|$)|\$popup(?:,|$)/.test(line)) continue;
      const separator = line.lastIndexOf('$');
      const options = line.slice(separator + 1).split(',');
      // The rule is being evaluated against a top-level popup, independently of site network traffic.
      const kept = options.filter((option) => option !== 'popup' && option !== 'subdocument' && option !== 'document');
      rules.push(line.slice(0, separator) + (kept.length ? '$' + kept.join(',') : ''));
    }
    popupRules = { engine: FiltersEngine.parse(rules.join('\n'), { loadExtendedSelectors: false }), Request };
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

module.exports = { isAdvertisingPopup };
