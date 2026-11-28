const { execFileSync } = require('node:child_process');

const selector = 'GAMESCOPECTRL_BASELAYER_WINDOW';
const appId = 3553296897;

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
  const previous = new Map();

  function release() {
    if (!engaged) return;
    engaged = false;
    for (const [target, value] of previous) {
      try {
        if (selected(target) === id) select(target, value);
      } catch {}
    }
    previous.clear();
  }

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
      } catch {}
    },
    returnToSteam() {
      release();
      window.hide();
    },
    restoreAfterKeyboardChange() {
      if (!engaged || !window.isVisible()) return;
      // Steam can clear the base layer when its modal keyboard changes visibility.
      for (const target of displays) {
        try {
          if (!selected(target)) select(target, id);
        } catch {}
      }
    },
  };
}

module.exports = { createGamescopeLaunch };
