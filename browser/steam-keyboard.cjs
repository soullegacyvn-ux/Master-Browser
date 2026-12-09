const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');

function createSteamKeyboard(windowId) {
  if (process.platform !== 'linux' || !process.env.XDG_RUNTIME_DIR) return null;
  const directory = path.join(process.env.XDG_RUNTIME_DIR, 'deck-browser');
  try {
    fs.mkdirSync(directory, { mode: 0o700 });
  } catch (error) {
    if (error.code !== 'EEXIST') return null;
  }

  let info;
  try { info = fs.lstatSync(directory); } catch { return null; }
  if (!info.isDirectory() || info.uid !== process.getuid() || (info.mode & 0o077)) return null;
  const requestPath = path.join(directory, 'request.json');
  const statusPath = path.join(directory, 'status.json');
  const browserPath = path.join(directory, 'browser-window.json');
  const visibilityPath = path.join(directory, 'keyboard-visibility.json');
  const menuPath = path.join(directory, 'menu.json');
  const browserId = randomUUID();
  let current;

  function writeRequest(file, request) {
    const temp = path.join(directory, randomUUID() + '.tmp');
    try {
      fs.writeFileSync(temp, JSON.stringify(request), { mode: 0o600, flag: 'wx' });
      fs.renameSync(temp, file);
      return true;
    } catch {
      try { fs.unlinkSync(temp); } catch {}
      return false;
    }
  }

  function readStatus(file, id) {
    try {
      const status = JSON.parse(fs.readFileSync(file, 'utf8'));
      const age = Date.now() - status.time;
      if (status.id === id && age >= 0 && age < 1500) return status.visible === true;
    } catch {}
    return null;
  }

  return {
    watchVisibility(callback) {
      try {
        const watcher = fs.watch(directory, { persistent: false }, (_event, filename) => {
          if (!filename || filename === 'status.json' || filename === 'keyboard-visibility.json') callback();
        });
        watcher.on('error', () => watcher.close());
        return () => watcher.close();
      } catch {
        return null;
      }
    },
    markFocused: () => writeRequest(browserPath, { id: browserId, windowId }),
    close() {
      try {
        const browser = JSON.parse(fs.readFileSync(browserPath, 'utf8'));
        if (browser.id === browserId) fs.unlinkSync(browserPath);
      } catch {}
    },
    requestSteamMenu: () => writeRequest(menuPath, { time: Date.now() }),
    requestMasterKeyboardInstall: () => writeRequest(menuPath, { action: 'install-keyboard', time: Date.now(), windowId }),
    request(bounds, multiline) {
      if (this.state()) return true;
      const request = { id: randomUUID(), time: Date.now(), windowId, bounds, multiline };
      if (!writeRequest(requestPath, request)) return false;
      current = request;
      return true;
    },
    state() {
      if (current) {
        const visible = readStatus(statusPath, current.id);
        if (visible === true) return 'open';
        if (visible === false || Date.now() - current.time >= 800) current = null;
      }
      if (readStatus(visibilityPath, browserId) === true) return 'open';
      return current ? 'pending' : null;
    },
  };
}

module.exports = { createSteamKeyboard };
