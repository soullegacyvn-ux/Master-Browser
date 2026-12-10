const { contextBridge, ipcRenderer } = require('electron');

const chrome = process.argv.includes('--deck-chrome');
const contextMenu = process.argv.includes('--deck-context-menu');
const action = (name, value) => ipcRenderer.send('browser-action', name, value);

const padCallbacks = new Set();
const nativePresses = [];
let nativeController;
let keyboardVisible = false;
let pointerLayout;
let incomingPointer;
if (process.isMainFrame) {
  ipcRenderer.on('pointer-layout', (_event, layout) => { pointerLayout = layout; });
  ipcRenderer.on('pointer-entry', (_event, x, y) => { incomingPointer = { x, y }; });
  ipcRenderer.on('deck-input', (_event, controller, visible) => {
    const prior = nativeController?.[0];
    const buttons = controller?.[0];
    if (prior && buttons && !visible && !keyboardVisible && document.hasFocus()) {
      const presses = buttons.map((down, index) => down && !prior[index]);
      if (presses.some(Boolean) && nativePresses.length < 16) nativePresses.push(presses);
    } else {
      nativePresses.length = 0;
    }
    nativeController = controller;
    keyboardVisible = visible;
  });
  window.addEventListener('blur', () => { nativePresses.length = 0; });
}

function focusedElement() {
  let element = document.activeElement;
  while (element?.shadowRoot?.activeElement) element = element.shadowRoot.activeElement;
  return element;
}

function editable(element) {
  return element instanceof HTMLElement && !element.readOnly && !element.disabled && element.inputMode !== 'none' &&
    (element instanceof HTMLTextAreaElement || element.isContentEditable ||
      (element instanceof HTMLInputElement &&
        ['text', 'email', 'password', 'url', 'search', 'tel', 'number'].includes(element.type)));
}

function privatePreviewField(field) {
  const autocomplete = /(?:^|\s)(?:current-password|new-password|one-time-code|cc-[\w-]+|transaction-(?:amount|currency)|webauthn)(?=\s|$)/i;
  const sensitive = /password|passcode|passphrase|(?:^|[\W_])(?:otp|pin|cvv|cvc|csc|iban)(?:[\W_]|$)|one[\W_]*time|(?:verification|security)[\W_]*code|payment|credit[\W_]*card|card[\W_]*(?:number|holder|expiry|expiration|code)|mật khẩu|mã xác minh|contraseña|mot de passe|kennwort/i;
  const meta = ['name', 'id', 'aria-label', 'placeholder', 'title']
    .map((name) => field.getAttribute(name) || '').join(' ').replace(/([a-z])([A-Z])/g, '$1 $2');
  return field.type === 'password' || ['numeric', 'decimal'].includes(field.inputMode) ||
    autocomplete.test(field.getAttribute('autocomplete') || '') || sensitive.test(meta);
}

function previewTyping() {
  if (!document.hasFocus() || document.visibilityState !== 'visible') return null;
  const field = focusedElement();
  if (!(field instanceof HTMLInputElement || field instanceof HTMLTextAreaElement) ||
      !field.isConnected || !editable(field) || field.matches(':disabled') ||
      field.closest('[inert], [hidden], [aria-hidden="true"]') || !field.getClientRects().length) return null;
  if (field instanceof HTMLInputElement && !['text', 'search', 'email', 'url', 'tel'].includes(field.type)) return null;
  if (chrome && (field.id !== 'address' || field !== document.getElementById('address'))) return null;
  if (privatePreviewField(field)) return null;
  if (!chrome && field.form && (field.form.elements.length > 128 ||
      Array.from(field.form.elements).some(privatePreviewField))) return null;
  const style = getComputedStyle(field);
  if ((style.webkitTextSecurity && style.webkitTextSecurity !== 'none') ||
      style.visibility !== 'visible' || Number(style.opacity) === 0 ||
      (field.checkVisibility && !field.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }))) return null;

  const text = field.value;
  if (chrome) {
    try {
      const address = new URL(text);
      const confidential = /(?:^|[_-])(?:password|passcode|otp|token|secret|api[_-]?key)(?:[_-]|$)/i;
      if (address.username || address.password ||
          (address.searchParams.has('code') && address.searchParams.has('state')) ||
          [...address.searchParams.keys(), ...new URLSearchParams(address.hash.slice(1)).keys()]
            .some((name) => confidential.test(name))) return null;
    } catch {
      // A plain search term has no URL components.
    }
  }
  const leading = field.selectionStart ?? text.length;
  const trailing = field.selectionEnd ?? leading;
  const backward = field.selectionDirection === 'backward';
  const caret = backward ? leading : trailing;
  const anchor = backward ? trailing : leading;
  let start = Math.max(0, Math.min(caret - 200, text.length - 400));
  let end = Math.min(text.length, start + 400);
  const lowSurrogate = (offset) => {
    const code = text.charCodeAt(offset);
    return code >= 0xdc00 && code <= 0xdfff;
  };
  if (lowSurrogate(start)) start++;
  if (lowSurrogate(end)) end--;
  const relative = (offset) => Math.max(0, Math.min(end, offset) - start);
  return { text: text.slice(start, end), anchor: relative(anchor), caret: relative(caret) };
}

function showKeyboard(element = focusedElement(), screenOrigin) {
  if (!document.hasFocus() || document.visibilityState !== 'visible' || !editable(element)) return;
  const rect = element.getBoundingClientRect();
  ipcRenderer.send('text-field-focus', [
    Math.max(0, rect.x), Math.max(0, rect.y),
    Math.min(rect.right, innerWidth) - Math.max(0, rect.x),
    Math.min(rect.bottom, innerHeight) - Math.max(0, rect.y),
  ], element instanceof HTMLTextAreaElement || element.isContentEditable, screenOrigin);
}

if (!chrome || process.isMainFrame) {
  ipcRenderer.on('read-typing-preview', (_event, requestId) => {
    ipcRenderer.send('typing-preview-result', requestId, previewTyping());
  });
  ipcRenderer.on('scroll-text-into-view', () => {
    const element = focusedElement();
    if (editable(element)) element.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  });
  let lastGesture = -Infinity;
  let pointerTarget;
  let screenOrigin;
  window.addEventListener('pointerdown', (event) => {
    if (!event.isTrusted || !event.isPrimary || event.button !== 0) return;
    const path = event.composedPath();
    const label = path.find((part) => part instanceof HTMLLabelElement);
    lastGesture = performance.now();
    pointerTarget = label?.control || path[0];
    screenOrigin = [event.screenX - event.clientX, event.screenY - event.clientY];
  }, true);
  window.addEventListener('keydown', (event) => {
    if (!event.isTrusted || event.repeat || event.key !== 'Tab') return;
    lastGesture = performance.now();
    pointerTarget = undefined;
    screenOrigin = undefined;
  }, true);
  window.addEventListener('blur', () => { lastGesture = -Infinity; });
  for (const type of ['focusin', 'click']) {
    window.addEventListener(type, (event) => {
      if (!event.isTrusted || performance.now() - lastGesture >= 450) return;
      const field = focusedElement();
      if (field && event.composedPath().includes(field) && (!pointerTarget || field.contains(pointerTarget))) {
        showKeyboard(field, screenOrigin);
      }
    }, true);
  }
}

function watchVideoButton() {
  const embedded = 'iframe[src*="youtube.com/embed/"], iframe[src*="youtube-nocookie.com/embed/"]';
  let settings = {};
  let host;
  let button;
  let selected;
  let timer;
  let lastScan = -Infinity;
  let anchors = [];

  function candidate(element) {
    if (element instanceof HTMLIFrameElement) {
      try {
        const url = new URL(element.src);
        const id = url.pathname.match(/^\/embed\/([\w-]{11})\/?$/)?.[1];
        if (url.protocol === 'https:' && id &&
            ['www.youtube.com', 'youtube.com', 'www.youtube-nocookie.com', 'youtube-nocookie.com'].includes(url.hostname)) {
          return { url: 'https://www.youtube.com/watch?v=' + id, playing: false };
        }
      } catch {}
      return null;
    }
    if (element.mediaKeys || element.srcObject || element.closest('.ad-showing')) return null;
    const playing = !element.paused && !element.ended;
    if (settings.youtube) return { url: settings.youtube, playing };
    const matches = [element.currentSrc, element.getAttribute('src'),
      ...Array.from(element.querySelectorAll('source[src]'), (source) => source.src)];
    for (const source of matches) {
      if (!source) continue;
      try {
        const url = new URL(source, document.baseURI);
        if (['http:', 'https:'].includes(url.protocol) && !/\.(m3u8|mpd|m4s|ts)$/i.test(url.pathname)) {
          return { url: url.href, playing };
        }
      } catch {}
    }
    return null;
  }

  function createControls() {
    host = document.createElement('deck-browser-video-control');
    for (const [name, value] of Object.entries({
      position: 'fixed', display: 'none', 'pointer-events': 'none',
      'z-index': '2147483647', margin: '0', padding: '0', border: '0',
    })) host.style.setProperty(name, value, 'important');
    const shadow = host.attachShadow({ mode: 'closed' });
    const stylesheet = new CSSStyleSheet();
    stylesheet.replaceSync(`
      :host { display: flex; gap: 6px; }
      button {
        box-sizing: border-box; min-height: 48px; padding: 0 15px; pointer-events: auto;
        background: #292929; color: #f1f1f1; border: 1px solid #515151;
        border-radius: 7px; font: 650 16px system-ui, sans-serif;
        white-space: nowrap; cursor: pointer;
      }
      button:hover { background: #343434; }
      button:focus-visible { outline: 2px solid #dedede; outline-offset: 2px; }
      @media (prefers-color-scheme: light) {
        button { background: #fafafa; color: #161616; border-color: #858585; }
        button:hover { background: #ededed; }
        button:focus-visible { outline-color: #343434; }
      }
    `);
    shadow.adoptedStyleSheets = [stylesheet];
    button = document.createElement('button');
    button.type = 'button';
    button.addEventListener('pointerdown', (event) => event.stopPropagation());
    button.addEventListener('click', (event) => {
      if (!event.isTrusted || !settings.enabled || !selected) return;
      event.preventDefault();
      event.stopPropagation();
      ipcRenderer.send('video-button-click', selected);
    });
    shadow.append(button);
  }

  function layout() {
    if (!settings.enabled) return;
    const now = performance.now();
    const fullscreen = document.fullscreenElement;
    if (now - lastScan > 600) {
      anchors = Array.from(document.querySelectorAll('video, ' + embedded)).slice(0, 32);
      lastScan = now;
    }
    let best;
    if (document.visibilityState === 'visible' && !(fullscreen instanceof HTMLVideoElement)) {
      for (const element of anchors) {
        if (!element.isConnected || (fullscreen && !fullscreen.contains(element)) ||
            !element.checkVisibility({ opacityProperty: true, visibilityProperty: true })) continue;
        const rect = element.getBoundingClientRect();
        const top = Math.max(0, rect.top);
        const bottom = Math.min(innerHeight, rect.bottom);
        const left = Math.max(0, rect.left);
        const right = Math.min(innerWidth, rect.right);
        if (right - left < 170 || bottom - top < 86) continue;
        const source = candidate(element);
        if (!source) continue;
        const score = (right - left) * (bottom - top) + (source.playing ? innerWidth * innerHeight : 0);
        if (!best || score > best.score) best = { url: source.url, top, bottom, right, score };
      }
    }
    selected = best?.url;
    if (!best || !document.documentElement) {
      host?.style.setProperty('display', 'none', 'important');
      return;
    }
    if (!host) createControls();
    const parent = fullscreen || document.documentElement;
    if (host.parentNode !== parent) parent.append(host);
    const label = settings.language === 'vi' ? 'Tải video' : 'Download video';
    if (button.getAttribute('aria-label') !== label) {
      button.setAttribute('aria-label', label);
      button.textContent = label;
    }
    host.style.setProperty('top', Math.round(Math.max(best.top + 8, best.bottom - 98)) + 'px', 'important');
    host.style.setProperty('left', Math.round(best.right - 10) + 'px', 'important');
    host.style.setProperty('transform', 'translateX(-100%)', 'important');
    host.style.setProperty('display', 'flex', 'important');
  }

  ipcRenderer.on('video-button-settings', (_event, next) => {
    settings = next;
    if (settings.enabled) {
      if (!timer) {
        lastScan = -Infinity;
        timer = setInterval(layout, 120);
      }
      layout();
    } else {
      clearInterval(timer);
      timer = undefined;
      selected = undefined;
      host?.remove();
    }
  });
}

if (process.isMainFrame) {
  if (!chrome) {
    watchVideoButton();
    for (const type of ['pointerdown', 'keydown']) {
      window.addEventListener(type, (event) => {
        if (!event.isTrusted || event.repeat) return;
        const activates = type === 'pointerdown' ? event.isPrimary && event.button === 0 :
          event.key === 'Enter' || event.key === ' ';
        ipcRenderer.send('page-gesture', activates ? 'activate' : 'other');
      }, true);
    }
    let scrollTimer;
    let lastScrollSent = -Infinity;
    function reportScroll() {
      scrollTimer = undefined;
      lastScrollSent = performance.now();
      ipcRenderer.send('page-scroll', location.href, [scrollX, scrollY]);
    }
    window.addEventListener('scroll', () => {
      if (scrollTimer !== undefined) return;
      const remaining = 150 - (performance.now() - lastScrollSent);
      if (remaining <= 0) reportScroll();
      else scrollTimer = setTimeout(reportScroll, remaining);
    }, { passive: true });
    window.addEventListener('pagehide', () => {
      if (scrollTimer === undefined) return;
      clearTimeout(scrollTimer);
      reportScroll();
    });
    const directFile = /\.(?:zip|rar|7z|tar(?:\.gz|\.bz2|\.xz)?|tgz|deb|rpm|appimage|msi|exe|dmg|iso|apk)$/i;
    function activateLink(event) {
      if (!event.isTrusted || event.defaultPrevented || event.shiftKey || event.altKey ||
          (event.button !== 0 && event.button !== 1)) return;
      const link = event.composedPath().find((item) => item instanceof HTMLAnchorElement);
      if (!link?.href || link.hasAttribute('download')) return;
      let url;
      try { url = new URL(link.href); } catch { return; }
      if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) return;
      if (event.button === 0 && !event.ctrlKey && !event.metaKey && link.target.toLowerCase() === '_blank' &&
          location.protocol === 'https:' && ['drive.google.com', 'docs.google.com'].includes(location.hostname) &&
          url.protocol === 'https:' && !url.port &&
          ((url.hostname === 'drive.usercontent.google.com' && url.pathname === '/download') ||
           (['drive.google.com', 'drive.usercontent.google.com'].includes(url.hostname) &&
            url.pathname === '/uc' && url.searchParams.get('export') === 'download'))) {
        return;
      }
      if (event.button === 0 && !event.ctrlKey && !event.metaKey && directFile.test(url.pathname)) {
        event.preventDefault();
        ipcRenderer.send('user-link', url.href, 'download');
      } else if (event.button === 1 || event.ctrlKey || event.metaKey || link.target.toLowerCase() === '_blank') {
        event.preventDefault();
        ipcRenderer.send('user-link', url.href, event.button === 1 || event.ctrlKey || event.metaKey
          ? 'background-tab' : 'foreground-tab');
      }
    }
    window.addEventListener('click', activateLink);
    window.addEventListener('auxclick', activateLink);

    if (location.protocol === 'https:' &&
        ['www.youtube.com', 'youtube.com', 'm.youtube.com', 'music.youtube.com',
          'www.youtube-nocookie.com', 'youtube-nocookie.com'].includes(location.hostname)) {
      let timer;
      let frame;
      let player;
      let lastButton;
      let lastClick = -Infinity;
      const playerSelector = '.html5-video-player, #movie_player, ytm-player';
      const selector = '.ytp-ad-skip-button-modern, .ytp-ad-skip-button, .ytp-skip-ad-button, ' +
        '.ytp-ad-skip-button-slot button, button.ytm-ad-skip-button, ytm-skip-ad-button-renderer button';
      function skipAvailableAd() {
        frame = undefined;
        if (document.visibilityState !== 'visible') return;
        for (const control of document.querySelectorAll(selector)) {
          const button = control.closest('button, [role="button"]') || control.querySelector('button, [role="button"]');
          if (button instanceof HTMLElement && button.closest(playerSelector) &&
              !button.matches(':disabled, [aria-disabled="true"]') &&
              button.checkVisibility({ opacityProperty: true, visibilityProperty: true }) &&
              button.getBoundingClientRect().width > 0 && button.getBoundingClientRect().height > 0) {
            if (button === lastButton && performance.now() - lastClick < 1250) return;
            lastButton = button;
            lastClick = performance.now();
            button.click();
            break;
          }
        }
      }
      const observer = new MutationObserver(() => {
        if (frame === undefined) frame = requestAnimationFrame(skipAvailableAd);
      });
      function syncPlayer() {
        const next = document.querySelector(playerSelector);
        if (next !== player) {
          observer.disconnect();
          player = next;
          if (player) observer.observe(player, { subtree: true, childList: true, attributes: true,
            attributeFilter: ['class', 'disabled', 'aria-disabled', 'hidden', 'style'] });
        }
        if (frame === undefined) frame = requestAnimationFrame(skipAvailableAd);
      }
      ipcRenderer.on('youtube-ad-skip', (_event, enabled) => {
        if (!enabled) {
          clearInterval(timer);
          if (frame !== undefined) cancelAnimationFrame(frame);
          observer.disconnect();
          frame = player = lastButton = undefined;
          timer = undefined;
        } else if (!timer) {
          syncPlayer();
          timer = setInterval(syncPlayer, 750);
        }
      });
    }
  }
}

if (contextMenu && process.isMainFrame) {
  contextBridge.exposeInMainWorld('contextMenu', {
    run: (command) => ipcRenderer.send('page-context-menu-action', command),
    show: (callback) => ipcRenderer.on('show-context-menu', (_event, config) => callback(config)),
    onPad: (callback) => { padCallbacks.add(callback); },
  });
} else if (chrome && process.isMainFrame) {
  contextBridge.exposeInMainWorld('deck', {
    action,
    chromeLayout: (height) => ipcRenderer.send('chrome-layout', height),
    showSteamKeyboard: () => showKeyboard(),
    onPad: (callback) => { padCallbacks.add(callback); },
    onState: (callback) => ipcRenderer.on('browser-state', (_event, state) => callback(state)),
    onAddress: (callback) => ipcRenderer.on('focus-address', (_event, fromController) => {
      callback();
      if (fromController) showKeyboard();
    }),
    onChromeFocus: (callback) => ipcRenderer.on('focus-chrome-control', (_event, control) => callback(control)),
    onChromeFocusRestore: (callback) => ipcRenderer.on('restore-chrome-focus', () => callback()),
    onPanel: (callback) => ipcRenderer.on('focus-panel', () => callback()),
    onPreferencesError: (callback) => ipcRenderer.on('preferences-error', () => callback()),
    onAddressError: (callback) => ipcRenderer.on('address-error', () => callback()),
    onNotice: (callback) => ipcRenderer.on('browser-notice', (_event, notice) => callback(notice)),
  });
}

if (process.isMainFrame) {
  ipcRenderer.on('exit-page-fullscreen', () => {
    if (document.fullscreenElement) void document.exitFullscreen().catch(() => {});
  });
  window.addEventListener('DOMContentLoaded', () => {
    let previous = null;
    let cursor;
    let x;
    let y;
    let pointerMode = false;
    let handOffAt = -Infinity;
    let frameTime = performance.now();

    function pointer(type, delta) {
      ipcRenderer.send('page-pointer', type, Math.round(x), Math.round(y), delta);
    }

    function stick(value) {
      const amount = Math.abs(value);
      return amount < 0.19 ? 0 : Math.sign(value) * ((amount - 0.19) / 0.81) ** 1.45;
    }

    function showCursor() {
      if (!cursor?.isConnected) {
        cursor = document.createElement('div');
        const styles = {
          position: 'fixed', width: '16px', height: '16px', border: '2px solid white',
          borderRadius: '50%', background: '#dedede', boxShadow: '0 0 0 2px #1e1e1e',
          pointerEvents: 'none', zIndex: '2147483647', margin: '0', padding: '0',
          inset: '0 auto auto 0', boxSizing: 'border-box',
        };
        for (const [name, value] of Object.entries(styles)) {
          const cssName = name.replace(/[A-Z]/g, (letter) => '-' + letter.toLowerCase());
          cursor.style.setProperty(cssName, value, 'important');
        }
        document.documentElement.append(cursor);
      }
      cursor.style.setProperty('transform', 'translate(' + (x - 8) + 'px,' + (y - 8) + 'px)', 'important');
      cursor.style.setProperty('display', 'block', 'important');
    }

    function hideCursor() {
      cursor?.style.setProperty('display', 'none', 'important');
    }

    window.addEventListener('blur', () => {
      pointerMode = false;
      hideCursor();
    });
    window.addEventListener('mousemove', (event) => {
      if (!cursor || (event.clientX === Math.round(x) && event.clientY === Math.round(y))) return;
      pointerMode = false;
      hideCursor();
    });

    function poll(now) {
      requestAnimationFrame(poll);
      const step = Math.min(32, now - frameTime);
      frameTime = now;
      const pad = !keyboardVisible && document.hasFocus() && (nativeController ||
        Array.from(navigator.getGamepads?.() || [])
          .filter((item) => item?.mapping === 'standard')
          .map((item) => [item.buttons.map((button) => button.pressed), item.axes])[0]);
      if (!pad) {
        previous = null;
        nativePresses.length = 0;
        hideCursor();
        return;
      }
      const [buttons, axes] = pad;
      const lastButtons = previous;
      const pressed = (index) => lastButtons && buttons[index] && !lastButtons[index];
      const presses = nativeController ? nativePresses.splice(0) : [buttons.map((_button, index) => pressed(index))];
      const command = !contextMenu && !nativeController && [[4, 'back'], [5, 'forward'], [2, 'address'], [3, 'bookmarks'],
        [8, 'tabs'], [9, 'address'], [10, 'toolbar']]
        .find(([index]) => pressed(index));
      previous = buttons;
      if (command) {
        pointerMode = false;
        hideCursor();
        action(command[1], true);
        return;
      }

      const analogX = stick(axes[0] || 0);
      const analogY = stick(axes[1] || 0);
      const arrived = !!incomingPointer;
      if (incomingPointer) {
        ({ x, y } = incomingPointer);
        incomingPointer = undefined;
        pointerMode = true;
      }
      const navigatingChrome = chrome && presses.some((edges) => [12, 13, 14, 15].some((index) => edges[index]));
      if (navigatingChrome) {
        pointerMode = false;
        hideCursor();
      } else if (chrome && (analogX || analogY)) {
        pointerMode = true;
      }

      if (chrome && (contextMenu || !pointerMode)) {
        for (const edges of presses) {
          const input = {
            accept: !!(edges[0] || edges[11]), cancel: !!edges[1], left: !!edges[14], right: !!edges[15],
            up: !!edges[12], down: !!edges[13],
          };
          if (Object.values(input).some(Boolean)) {
            for (const callback of padCallbacks) callback(input);
          }
        }
        return;
      }

      const dx = analogX + (chrome ? 0 : Number(buttons[15]) - Number(buttons[14]));
      const dy = analogY + (chrome ? 0 : Number(buttons[13]) - Number(buttons[12]));
      const scroll = stick(axes[3] || 0);
      const chromeAbove = chrome && pointerLayout?.edge === 'top';
      const minY = chrome && pointerLayout?.edge === 'bottom' ? pointerLayout.boundary : 0;
      const maxY = chromeAbove ? pointerLayout.boundary - 1 : innerHeight - 1;
      x = Math.max(0, Math.min(innerWidth - 1, (x ?? innerWidth / 2) + dx * step * 0.95));
      const previousY = Math.max(minY, Math.min(maxY, y ?? (minY + maxY) / 2));
      const rawY = previousY + dy * step * 0.95;
      const crossesEdge = pointerLayout && analogY && (pointerLayout.edge === 'top'
        ? chrome ? analogY > 0 && rawY > maxY : analogY < 0 && rawY < 0
        : chrome ? analogY < 0 && rawY < minY : analogY > 0 && rawY > maxY);
      y = Math.max(minY, Math.min(maxY, rawY));
      if (crossesEdge && now - handOffAt >= 100) {
        handOffAt = now;
        ipcRenderer.send('pointer-handoff', Math.round(x), pointerLayout.edge);
        return;
      }
      if (arrived || dx || dy || presses.some((edges) => edges[0] || edges[1] || edges[11])) {
        showCursor();
        pointer('move');
      }
      if (scroll) pointer('scroll', -scroll * step * 1.7);
      for (const edges of presses) {
        if (edges[0] || edges[11]) pointer('click');
        if (edges[1]) pointer('right-click');
      }
    }

    requestAnimationFrame(poll);
  }, { once: true });
}
