const { execFileSync, spawn } = require('node:child_process');
const { createInterface } = require('node:readline');

const selector = 'GAMESCOPECTRL_BASELAYER_WINDOW';
const focusWindow = 'GAMESCOPE_FOCUSED_WINDOW';
const focusApp = 'GAMESCOPE_FOCUSED_APP';
const appId = 3553296897;
const steamUIAppId = 769;

function createGamescopeLaunch(window, rootDisplay) {
  const display = process.env.DISPLAY;
  const displays = [...new Set([display, rootDisplay])];
  const id = window.getNativeWindowHandle().readUInt32LE();
  const command = (target, args) => execFileSync('/usr/bin/xprop', ['-display', target, ...args],
    { timeout: 500, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
  const selected = (target) => Number(/\(CARDINAL\) = (\d+)/.exec(command(target, ['-root', selector]))?.[1]) || 0;
  const select = (target, value) => command(target, ['-root', '-f', selector, '32c', '-set', selector, String(value)]);
  let engaged = false;
  let opened = false;
  let hadFocus = false;
  let focusWatcher;
  const previous = new Map();

  function focus() {
    const result = command(rootDisplay, ['-root', focusWindow, focusApp]);
    return Object.fromEntries([...result.matchAll(/^([A-Z_]+)\(CARDINAL\) = (\d+)$/gm)]
      .map(([, property, value]) => [property, Number(value)]));
  }

  function stopWatchingFocus() {
    if (!focusWatcher) return;
    const { child, lines } = focusWatcher;
    focusWatcher = undefined;
    lines.close();
    child.kill();
  }

  function release() {
    if (!engaged) return;
    engaged = false;
    hadFocus = false;
    stopWatchingFocus();
    for (const [target, value] of previous) {
      try {
        if (selected(target) === id) select(target, value);
      } catch {}
    }
    previous.clear();
  }

  function refreshFocus() {
    if (!engaged) return;
    try {
      const current = focus();
      if (current[focusWindow] === id && current[focusApp] === appId) hadFocus = true;
      else if (hadFocus && current[focusApp] && current[focusApp] !== appId && current[focusApp] !== steamUIAppId) {
        release();
      }
    } catch {}
  }

  function watchFocus() {
    if (focusWatcher) return;
    const child = spawn('/usr/bin/xprop', ['-display', rootDisplay, '-root', '-spy', focusApp, focusWindow],
      { stdio: ['ignore', 'pipe', 'ignore'] });
    const lines = createInterface({ input: child.stdout });
    focusWatcher = { child, lines };
    lines.on('line', refreshFocus);
    child.on('error', () => {
      if (focusWatcher?.child === child) stopWatchingFocus();
    });
  }

  window.on('blur', refreshFocus);
  window.on('hide', release);
  window.on('minimize', release);
  window.on('close', release);

  return {
    wasOpened: () => opened,
    yieldToSteam: release,
    show() {
      opened = true;
      if (window.isMinimized()) window.restore();
      window.show();
      window.setFullScreen(true);
      window.focus();
      try {
        // Gamescope requires a window app ID and separately controls Xwayland input focus.
        command(display, ['-id', String(id), '-f', 'STEAM_GAME', '32c', '-set', 'STEAM_GAME', String(appId)]);
        engaged = true;
        for (const target of displays) {
          const current = selected(target);
          if (!previous.has(target)) previous.set(target, current === id ? 0 : current);
          if (current !== id) select(target, id);
        }
        watchFocus();
        return true;
      } catch {
        release();
        return false;
      }
    },
    returnToSteam() {
      release();
      window.hide();
    },
    restoreAfterKeyboardChange() {
      if (!engaged || !window.isVisible()) return;
      // Steam can clear the base layer when its modal keyboard changes visibility.
      try {
        const current = focus();
        if (current[focusWindow] !== id || current[focusApp] !== appId) return;
      } catch { return; }
      for (const target of displays) {
        try {
          if (!selected(target)) select(target, id);
        } catch {}
      }
    },
  };
}

module.exports = { createGamescopeLaunch };
