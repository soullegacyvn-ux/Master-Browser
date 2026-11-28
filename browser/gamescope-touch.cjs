const { execFile, execFileSync, spawn } = require('node:child_process');
const { readdirSync } = require('node:fs');
const { createInterface } = require('node:readline');

const touchProperty = 'STEAM_TOUCH_CLICK_MODE';
const focusProperty = 'GAMESCOPE_FOCUSED_WINDOW';
const passthrough = 4;

function properties(output) {
  const result = {};
  for (const line of output.split('\n')) {
    const match = /^([A-Z_]+)\(CARDINAL\) = (\d+)$/.exec(line);
    if (match) result[match[1]] = Number(match[2]);
  }
  return result;
}

function query(display, ...args) {
  return new Promise((resolve) => {
    execFile('/usr/bin/xprop', ['-display', display, '-root', ...args],
      { timeout: 500 }, (error, output) => resolve(error ? {} : properties(output)));
  });
}

function setModeArgs(display, mode) {
  return ['-display', display, '-root', '-f', touchProperty, '32c', '-set', touchProperty, String(mode)];
}

async function gamescopeRoot() {
  const display = process.env.DISPLAY;
  if (process.platform !== 'linux' || !/^:\d+(?:\.\d+)?$/.test(display || '')) return;
  const current = await query(display, 'GAMESCOPE_PID', 'GAMESCOPE_XWAYLAND_SERVER_ID');
  if (!current.GAMESCOPE_PID) return;
  if (current.GAMESCOPE_XWAYLAND_SERVER_ID === 0) return display;

  const displays = readdirSync('/tmp/.X11-unix').filter((name) => /^X\d+$/.test(name))
    .map((name) => ':' + name.slice(1));
  const candidates = await Promise.all(displays.map(async (candidate) => ({
    display: candidate, info: await query(candidate, 'GAMESCOPE_PID', 'GAMESCOPE_XWAYLAND_SERVER_ID'),
  })));
  const root = candidates.find(({ info }) =>
    info.GAMESCOPE_PID === current.GAMESCOPE_PID && info.GAMESCOPE_XWAYLAND_SERVER_ID === 0);
  return root?.display;
}

async function enableGamescopeTouch(window, rootDisplay) {
  if (!rootDisplay || window.isDestroyed()) return;
  const windowId = window.getNativeWindowHandle().readUInt32LE();
  const state = {};
  let ownPreviousMode;
  let writing = false;
  let stopped = false;
  const watcher = spawn('/usr/bin/xprop', ['-display', rootDisplay, '-root', '-spy', focusProperty, touchProperty],
    { stdio: ['ignore', 'pipe', 'ignore'] });
  watcher.on('error', () => {});

  function refresh() {
    if (stopped || writing || !window.isFocused() || state[focusProperty] !== windowId) return;
    const mode = state[touchProperty];
    if (!Number.isInteger(mode) || mode === passthrough) return;
    writing = true;
    execFile('/usr/bin/xprop', setModeArgs(rootDisplay, passthrough), { timeout: 500 }, (error) => {
      if (!error) ownPreviousMode = mode;
      writing = false;
    });
  }

  const lines = createInterface({ input: watcher.stdout });
  lines.on('line', (line) => {
    Object.assign(state, properties(line));
    refresh();
  });
  window.on('focus', refresh);
  window.on('close', () => {
    stopped = true;
    watcher.kill();
    if (ownPreviousMode === undefined) return;
    try {
      const live = properties(execFileSync('/usr/bin/xprop',
        ['-display', rootDisplay, '-root', focusProperty, touchProperty], { timeout: 400, encoding: 'utf8' }));
      if (live[focusProperty] === windowId && live[touchProperty] === passthrough) {
        execFileSync('/usr/bin/xprop', setModeArgs(rootDisplay, ownPreviousMode), { timeout: 400 });
      }
    } catch {}
  });
}

module.exports = { enableGamescopeTouch, gamescopeRoot };
