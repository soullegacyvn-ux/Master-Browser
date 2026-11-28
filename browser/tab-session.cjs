const fs = require('node:fs');
const path = require('node:path');
const { webURL } = require('./address.cjs');

function createTabSession(directory) {
  const file = path.join(directory, 'tabs.json');
  const temp = file + '.' + process.pid + '.tmp';
  let saved;
  try { saved = JSON.parse(fs.readFileSync(file, 'utf8')); } catch {}
  const tabs = (Array.isArray(saved?.tabs) ? saved.tabs : []).map((tab) => ({
    url: typeof tab?.url === 'string' ? webURL(tab.url) : null,
    title: typeof tab?.title === 'string' ? tab.title.slice(0, 256) : '',
    showPage: tab?.showPage === true,
  }));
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

module.exports = { createTabSession };
