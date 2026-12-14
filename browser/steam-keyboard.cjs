const fs = require('node:fs');
const net = require('node:net');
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
  const previewPath = path.join(directory, 'preview-' + browserId + '.sock');
  const premiumPath = path.join(directory, 'premium-request.json');
  let current;
  let previewServer;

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

  function cancelPending() {
    if (!current) return;
    try {
      if (JSON.parse(fs.readFileSync(requestPath, 'utf8')).id === current.id) fs.unlinkSync(requestPath);
    } catch {}
    current = null;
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
    servePreview(readPreview) {
      let ready = false;
      let pending = false;
      const command = 'preview\n';
      previewServer = net.createServer((socket) => {
        socket.on('error', () => socket.destroy());
        socket.setTimeout(350, () => socket.destroy());
        let request = '';
        socket.on('data', async (chunk) => {
          if (chunk.length + request.length > command.length) {
            socket.end('null\n');
            return;
          }
          request += chunk.toString('latin1');
          if (!command.startsWith(request)) {
            socket.end('null\n');
            return;
          }
          if (request !== command) return;
          socket.pause();
          if (!ready || pending) {
            socket.end('null\n');
            return;
          }
          pending = true;
          let preview = null;
          try {
            preview = await readPreview();
          } catch {
            // A window or its renderer can close while a preview is in flight.
          } finally {
            pending = false;
          }
          if (!socket.destroyed) socket.end(JSON.stringify(preview ?? null) + '\n');
        });
      });
      previewServer.on('error', () => { ready = false; });
      previewServer.listen(previewPath, () => {
        try {
          fs.chmodSync(previewPath, 0o600);
          ready = true;
        } catch {
          previewServer.close();
        }
      });
      previewServer.unref();
    },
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
    cancelPending,
    close() {
      cancelPending();
      previewServer?.close();
      try {
        const browser = JSON.parse(fs.readFileSync(browserPath, 'utf8'));
        if (browser.id === browserId) fs.unlinkSync(browserPath);
      } catch {}
    },
    requestSteamMenu: () => writeRequest(menuPath, { time: Date.now() }),
    requestMasterKeyboardInstall: () => writeRequest(menuPath, { action: 'install-keyboard', time: Date.now(), windowId }),
    async requestPremium(action, code) {
      const id = randomUUID();
      const reply = path.join(directory, 'premium-' + id + '.json');
      if (!writeRequest(premiumPath, { id, browserId, action, code, windowId, time: Date.now() })) return null;
      const expires = performance.now() + 35_000;
      try {
        while (performance.now() < expires) {
          try {
            const data = JSON.parse(fs.readFileSync(reply, 'utf8'));
            return data.id === id && data.browserId === browserId ? data : null;
          } catch (error) {
            if (error.code !== 'ENOENT') return null;
          }
          await new Promise((resolve) => setTimeout(resolve, 180));
        }
      } finally {
        try { fs.unlinkSync(reply); } catch {}
        try {
          if (JSON.parse(fs.readFileSync(premiumPath, 'utf8')).id === id) fs.unlinkSync(premiumPath);
        } catch {}
      }
      return null;
    },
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
        if (visible === false) current = null;
        else if (Date.now() - current.time >= 800) cancelPending();
      }
      if (readStatus(visibilityPath, browserId) === true) return 'open';
      return current ? 'pending' : null;
    },
  };
}

module.exports = { createSteamKeyboard };
