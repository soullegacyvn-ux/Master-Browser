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
  const menuPath = path.join(directory, 'menu.json');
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

  return {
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
      if (!current) return null;
      try {
        const status = JSON.parse(fs.readFileSync(statusPath, 'utf8'));
        if (status.id === current.id && Date.now() - status.time < 1500) {
          if (!status.visible) current = null;
          return status.visible ? 'open' : null;
        }
      } catch {}
      if (Date.now() - current.time < 800) return 'pending';
      current = null;
      return null;
    },
  };
}

module.exports = { createSteamKeyboard };
