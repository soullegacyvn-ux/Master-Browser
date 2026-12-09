const fs = require('node:fs');
const path = require('node:path');
const { webURL } = require('./address.cjs');

const historyLimit = 24;

function normalizeScroll(position) {
  if (!Array.isArray(position) || position.length !== 2 ||
      !position.every((value) => Number.isFinite(value) && Math.abs(value) <= 10_000_000)) return;
  if (position.some(Boolean)) return position.map(Math.round);
}

function normalizeHistory({ entries, index } = {}, url) {
  if (!Array.isArray(entries) || entries.length > historyLimit || !Number.isInteger(index) ||
      index < 0 || index >= entries.length) return;
  const clean = entries.map((entry) => ({
    url: typeof entry?.url === 'string' && entry.url.length <= 8192 ? webURL(entry.url) : null,
    title: typeof entry?.title === 'string' ? entry.title.slice(0, 256) : '',
  }));
  if (clean[index].url !== url || clean.some((entry) => !entry.url)) return;
  return { index, entries: clean };
}

function createTabSession(directory) {
  const file = path.join(directory, 'tabs.json');
  const temp = file + '.' + process.pid + '.tmp';
  let saved;
  try { saved = JSON.parse(fs.readFileSync(file, 'utf8')); } catch {}
  const tabs = (Array.isArray(saved?.tabs) ? saved.tabs : []).map((tab) => {
    const url = typeof tab?.url === 'string' ? webURL(tab.url) : null;
    return {
      url,
      title: typeof tab?.title === 'string' ? tab.title.slice(0, 256) : '',
      showPage: tab?.showPage === true,
      navigation: url ? normalizeHistory(tab?.navigation || undefined, url) : undefined,
      scroll: url ? normalizeScroll(tab?.scroll) : undefined,
    };
  });
  const index = Math.max(0, Math.min(tabs.length - 1, Number.isInteger(saved?.index) ? saved.index : 0));
  let written = JSON.stringify({ tabs, index });
  return {
    restore: () => ({ tabs, index }),
    save(state) {
      const next = JSON.stringify(state);
      if (next === written) return;
      try {
        fs.writeFileSync(temp, next, { mode: 0o600 });
        fs.renameSync(temp, file);
        written = next;
      } catch {
        try { fs.unlinkSync(temp); } catch {}
      }
    },
  };
}

module.exports = { createTabSession, historyLimit, normalizeHistory, normalizeScroll };
