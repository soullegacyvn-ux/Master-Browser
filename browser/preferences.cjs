const fs = require('node:fs');
const path = require('node:path');
const { webURL, searchEngines } = require('./address.cjs');

const options = {
  theme: ['dark', 'light'],
  toolbarPosition: ['top', 'bottom'],
  engine: Object.keys(searchEngines),
  videoButton: [true, false],
};

function loadPreferences(directory) {
  const file = path.join(directory, 'browser-preferences.json');
  const settingsDirectory = path.join(directory, 'quick-settings');
  let saved;
  try { saved = JSON.parse(fs.readFileSync(file, 'utf8')); } catch {}
  const seen = new Set();
  let state = {
    videoButton: saved?.videoButton !== false,
    toolbarPosition: saved?.toolbarPosition === 'bottom' ? 'bottom' : 'top',
    theme: saved?.theme === 'light' ? 'light' : 'dark',
    keyboardArchive: typeof saved?.keyboardArchive === 'string' && path.isAbsolute(saved.keyboardArchive)
      ? saved.keyboardArchive : '',
    engine: Object.hasOwn(searchEngines, saved?.engine) ? saved.engine : 'google',
    bookmarks: (Array.isArray(saved?.bookmarks) ? saved.bookmarks : []).flatMap((entry) => {
      const url = typeof entry?.url === 'string' ? webURL(entry.url) : null;
      if (!url || seen.has(url)) return [];
      seen.add(url);
      return [{ url, title: typeof entry.title === 'string' ? entry.title : url }];
    }),
  };
  const legacySettings = Object.fromEntries(Object.keys(options).map((key) => [key, state[key]]));

  let watcher;
  let dirty = false;
  let nextCheck = 0;
  function close() {
    watcher?.close();
    watcher = undefined;
  }
  try {
    fs.mkdirSync(settingsDirectory, { mode: 0o700, recursive: true });
    watcher = fs.watch(settingsDirectory, { persistent: false }, (event, name) => {
      if (event === 'rename' && name === 'quick-settings') close();
      if (!name || name.endsWith('.json')) dirty = true;
    });
    watcher.once('error', close);
  } catch { /* Fall back to the regular settings poll on unsupported filesystems. */ }

  function refreshSettings() {
    dirty = false;
    nextCheck = performance.now() + 30_000;
    const changed = {};
    for (const [key, allowed] of Object.entries(options)) {
      let value;
      try { value = JSON.parse(fs.readFileSync(path.join(settingsDirectory, key + '.json'), 'utf8')); } catch {}
      if (!allowed.includes(value)) value = legacySettings[key];
      if (value !== state[key]) changed[key] = value;
    }
    if (!Object.keys(changed).length) return false;
    state = { ...state, ...changed };
    return true;
  }

  refreshSettings();
  return {
    read: () => state,
    refreshSettings,
    close,
    pollSettings() {
      // Reconcile missed notifications eventually. Without a watcher, keep the old cadence.
      if (watcher && !dirty && performance.now() < nextCheck) return false;
      return refreshSettings();
    },
    setSetting(key, value) {
      if (!Object.hasOwn(options, key) || !options[key].includes(value)) return false;
      const file = path.join(settingsDirectory, key + '.json');
      const temp = file + '.' + process.pid + '.tmp';
      try {
        fs.mkdirSync(settingsDirectory, { mode: 0o700, recursive: true });
        fs.writeFileSync(temp, JSON.stringify(value), { mode: 0o600 });
        fs.renameSync(temp, file);
      } catch {
        try { fs.unlinkSync(temp); } catch {}
        return false;
      }
      refreshSettings();
      return true;
    },
    save(next) {
      const temp = file + '.' + process.pid + '.tmp';
      try {
        fs.writeFileSync(temp, JSON.stringify({ ...next, ...legacySettings }), { mode: 0o600 });
        fs.renameSync(temp, file);
        state = next;
        return true;
      } catch {
        try { fs.unlinkSync(temp); } catch {}
        return false;
      }
    },
  };
}

module.exports = { loadPreferences };
