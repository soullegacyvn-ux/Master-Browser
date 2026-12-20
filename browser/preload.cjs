const { contextBridge, ipcRenderer, webFrame } = require('electron');

const chrome = process.argv.includes('--deck-chrome');
const contextMenu = process.argv.includes('--deck-context-menu');
const action = (name, value) => ipcRenderer.send('browser-action', name, value);

const padCallbacks = new Set();
const nativePresses = [];
let nativeController;
let keyboardVisible = false;
let pointerLayout;
let incomingPointer;
let wakeController;

// Serialized into YouTube's page world. This uses only standard web APIs.
function filterYouTubePlayerAds(enabled) {
  const filter = Symbol.for('masterBrowser.youtubePlayerAds');
  const existing = window[filter];
  if (!enabled) {
    existing?.();
    return;
  }
  if (existing) return;

  const restore = [];
  const adFields = ['adPlacements', 'adSlots', 'playerAds'];
  const api = location.origin + '/youtubei/v1/';
  let active = true;

  function playerEndpoint(url) {
    if (!active || !url?.startsWith(api)) return false;
    const method = url.slice(api.length).split(/[?#]/, 1)[0];
    return method === 'player' || method === 'next';
  }

  function filterPlayer(player) {
    if (player?.playabilityStatus?.status !== 'OK' || (!player.streamingData && !player.videoDetails)) return player;
    let filtered;
    for (const field of adFields) {
      if (!Object.hasOwn(player, field) || !Array.isArray(player[field]) || !player[field].length) continue;
      filtered ??= { ...player };
      filtered[field] = [];
    }
    return filtered ?? player;
  }

  function filterResponse(body) {
    const filtered = filterPlayer(body);
    const nested = body?.playerResponse;
    const filteredNested = filterPlayer(nested);
    return filteredNested === nested ? filtered : { ...filtered, playerResponse: filteredNested };
  }

  function filterText(text) {
    if (text.length > 4_194_304 || !adFields.some(field => text.includes('"' + field + '"'))) return text;
    const offset = text.startsWith(")]}'") ? text.indexOf('\n') + 1 : 0;
    try {
      const body = JSON.parse(text.slice(offset));
      const filtered = filterResponse(body);
      return body === filtered ? text : text.slice(0, offset) + JSON.stringify(filtered);
    } catch {
      return text;
    }
  }

  const initial = 'ytInitialPlayerResponse';
  const original = Object.getOwnPropertyDescriptor(window, initial);
  if (!original || (original.configurable && original.writable)) {
    let raw = original?.value;
    let filtered = filterPlayer(raw);
    const get = () => filtered;
    const set = (player) => { raw = player; filtered = active ? filterPlayer(player) : player; };
    Object.defineProperty(window, initial, {
      configurable: true, enumerable: original?.enumerable ?? true, get, set,
    });
    restore.push(() => {
      if (Object.getOwnPropertyDescriptor(window, initial)?.get !== get) return;
      if (original || raw !== undefined) {
        Object.defineProperty(window, initial, {
          configurable: true, enumerable: true, writable: true, ...original, value: raw,
        });
      } else delete window[initial];
    });
  }

  for (const [field, prune] of [['json', filterResponse], ['text', filterText]]) {
    const prototype = Response.prototype;
    const descriptor = Object.getOwnPropertyDescriptor(prototype, field);
    if (!descriptor?.configurable || typeof descriptor.value !== 'function') continue;
    const read = function (...args) {
      const result = Reflect.apply(descriptor.value, this, args);
      if (!this.ok || !playerEndpoint(this.url)) return result;
      return result.then(body => active ? prune(body) : body);
    };
    Object.defineProperty(prototype, field, { ...descriptor, value: read });
    restore.push(() => {
      if (Object.getOwnPropertyDescriptor(prototype, field)?.value === read) {
        Object.defineProperty(prototype, field, descriptor);
      }
    });
  }

  const xhr = XMLHttpRequest.prototype;
  const open = Object.getOwnPropertyDescriptor(xhr, 'open');
  if (open?.configurable && typeof open.value === 'function') {
    const responses = new WeakMap();
    const begin = function (...args) {
      responses.delete(this);
      return Reflect.apply(open.value, this, args);
    };
    Object.defineProperty(xhr, 'open', { ...open, value: begin });
    restore.push(() => {
      if (xhr.open === begin) Object.defineProperty(xhr, 'open', open);
    });
    for (const field of ['response', 'responseText']) {
      const descriptor = Object.getOwnPropertyDescriptor(xhr, field);
      if (!descriptor?.configurable || typeof descriptor.get !== 'function') continue;
      const get = function () {
        const value = Reflect.apply(descriptor.get, this, []);
        if (this.readyState !== 4 || this.status < 200 || this.status >= 300 ||
            !playerEndpoint(this.responseURL)) return value;
        let cached = responses.get(this);
        if (!cached) {
          cached = {};
          responses.set(this, cached);
        }
        if (!Object.hasOwn(cached, field)) {
          cached[field] = typeof value === 'string' ? filterText(value) :
            this.responseType === 'json' ? filterResponse(value) : value;
        }
        return cached[field];
      };
      Object.defineProperty(xhr, field, { ...descriptor, get });
      restore.push(() => {
        if (Object.getOwnPropertyDescriptor(xhr, field)?.get === get) {
          Object.defineProperty(xhr, field, descriptor);
        }
      });
    }
  }

  Object.defineProperty(window, filter, {
    configurable: true,
    value: () => {
      active = false;
      for (const undo of restore) undo();
      delete window[filter];
    },
  });
}

if (process.isMainFrame) {
  ipcRenderer.on('pointer-layout', (_event, layout) => { pointerLayout = layout; });
  ipcRenderer.on('pointer-entry', (_event, x, y) => {
    incomingPointer = { x, y };
    wakeController?.();
  });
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
    wakeController?.();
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

function privatePreviewField(field, checkLabels = false) {
  const autocomplete = /(?:^|\s)(?:current-password|new-password|one-time-code|cc-[\w-]+|transaction-(?:amount|currency)|webauthn)(?=\s|$)/i;
  const sensitive = /pass[\s_-]*(?:w(?:or)?d|code|phrase)|(?:^|[^a-z])(?:otp|pin|cvv|cvc|csc|iban)(?:[^a-z]|$)|one[\W_]*time|(?:verification|security|auth)[\W_]*code|payment|credit[\W_]*card|card[\W_]*(?:number|holder|expiry|expiration|code)|access[\W_]*token|api[\W_]*key|mật khẩu|mã xác (?:minh|thực)|contraseña|mot de passe|kennwort/i;
  const privateHint = (value) => value.length > 2048 || sensitive.test(value
    .replace(/([a-z])([A-Z])/g, '$1 $2').replace(/([A-Z])([A-Z][a-z])/g, '$1 $2'));
  if (field.type === 'password' || ['numeric', 'decimal'].includes(field.inputMode) ||
      autocomplete.test(field.getAttribute('autocomplete') || '')) return true;
  const meta = ['name', 'id', 'aria-label', 'placeholder', 'title']
    .map((name) => field.getAttribute(name) || '').join(' ');
  if (privateHint(meta) || (field.shadowRoot && privateHint(field.localName))) return true;
  if (!checkLabels) return false;
  const labels = field.labels;
  for (let index = 0; index < 8 && labels?.[index]; index++) {
    if (privateHint(labels[index].textContent)) return true;
  }
  const labelledBy = field.getAttribute('aria-labelledby');
  if (labelledBy) {
    const root = field.getRootNode();
    for (const id of labelledBy.slice(0, 256).split(/\s+/, 8)) {
      const label = id && root.getElementById(id);
      if (label && label !== field && privateHint(label.textContent)) return true;
      if (root !== document && id && privateHint(document.getElementById(id)?.textContent || '')) return true;
    }
  }
  return false;
}

function previewTyping() {
  if (!document.hasFocus() || document.visibilityState !== 'visible') return null;
  const blocked = (element) => {
    if (!element.isConnected || element.inputMode === 'none' ||
        element.closest(':disabled, [inert], [hidden], [aria-hidden="true" i], [aria-readonly="true" i], [aria-disabled="true" i]') ||
        privatePreviewField(element, true)) return true;
    const form = !chrome && (element.form || element.closest('form'));
    if (form) {
      const controls = form.elements;
      if (!(controls instanceof HTMLFormControlsCollection) || controls.length > 128) return true;
      for (const control of controls) {
        if (control !== element && privatePreviewField(control)) return true;
      }
    }
    return false;
  };
  // A web component can identify a PIN or login field on its host alone.
  let field = document.activeElement;
  for (let depth = 0; field?.shadowRoot?.activeElement; depth++) {
    if (depth >= 8 || blocked(field)) return null;
    field = field.shadowRoot.activeElement;
  }
  const native = field instanceof HTMLInputElement || field instanceof HTMLTextAreaElement;
  if (!editable(field) || (!native && (!field.isContentEditable || !field.hasAttribute('contenteditable')))) return null;
  if (field instanceof HTMLInputElement && !['text', 'search', 'email', 'url', 'tel'].includes(field.type)) return null;
  if (chrome && (!native || field.id !== 'address' || field !== document.getElementById('address'))) return null;
  if (blocked(field)) return null;
  const box = field.getBoundingClientRect();
  if (!box.width || !box.height || box.right <= 0 || box.bottom <= 0 ||
      box.left >= innerWidth || box.top >= innerHeight) return null;
  const style = getComputedStyle(field);
  if ((style.webkitTextSecurity && style.webkitTextSecurity !== 'none') ||
      style.visibility !== 'visible' || Number(style.opacity) === 0 ||
      (field.checkVisibility && !field.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }))) return null;

  let text, anchor, caret;
  if (native) {
    text = field.value;
    const leading = field.selectionStart ?? text.length;
    const trailing = field.selectionEnd ?? leading;
    const backward = field.selectionDirection === 'backward';
    caret = backward ? leading : trailing;
    anchor = backward ? trailing : leading;
  } else {
    // Do not crawl a rich editor or include hidden descendants or a selection outside it.
    const child = field.firstChild;
    if (child?.nodeType !== Node.TEXT_NODE || field.lastChild !== child) return null;
    const selection = document.getSelection();
    if (selection?.anchorNode !== child || selection.focusNode !== child) return null;
    text = child.data;
    anchor = selection.anchorOffset;
    caret = selection.focusOffset;
  }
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

function leaveRequestedField() {
  ipcRenderer.send('text-field-blur');
}

function showKeyboard(element = focusedElement(), screenOrigin) {
  if (!document.hasFocus() || document.visibilityState !== 'visible' || !editable(element)) return;
  const rect = element.getBoundingClientRect();
  element.addEventListener('blur', leaveRequestedField, { once: true });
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
  // Focus can come from navigation, Tab, or the start of a drag. Only a
  // completed tap should open Steam's keyboard. Controller commands are explicit.
  let tap;
  function clearTap() { tap = undefined; }
  window.addEventListener('pointerdown', (event) => {
    clearTap();
    if (!event.isTrusted || !event.isPrimary || event.button !== 0) return;
    const path = event.composedPath();
    const label = path.find((part) => part instanceof HTMLLabelElement);
    const target = label?.control || path[0];
    if (!editable(target)) return;
    // A touch can focus the DOM input while Electron still routes keys to the
    // page's WebContentsView. Transfer native focus before the click arrives.
    if (chrome) action('focus-toolbar-input');
    tap = { target, id: event.pointerId, x: event.clientX, y: event.clientY,
      origin: [event.screenX - event.clientX, event.screenY - event.clientY] };
  }, true);
  window.addEventListener('pointerup', (event) => {
    if (!tap || !event.isTrusted) return;
    if (event.pointerId !== tap.id || Math.hypot(event.clientX - tap.x, event.clientY - tap.y) > 10) clearTap();
  }, true);
  window.addEventListener('pointercancel', clearTap, true);
  window.addEventListener('keydown', clearTap, true);
  window.addEventListener('contextmenu', clearTap, true);
  window.addEventListener('blur', clearTap);
  window.addEventListener('click', (event) => {
    if (!tap || !event.isTrusted || event.button !== 0) return;
    const field = focusedElement();
    // A label forwards its click to its control after the label's own click.
    if (!editable(field) || !field.contains(tap.target) || !event.composedPath().includes(field)) return;
    const { origin } = tap;
    clearTap();
    showKeyboard(field, origin);
  }, true);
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
    clearTimeout(timer);
    timer = undefined;
    if (!settings.enabled || document.visibilityState !== 'visible') return;
    const now = performance.now();
    const fullscreen = document.fullscreenElement;
    if (now - lastScan > 600) {
      anchors = Array.from(document.querySelectorAll('video, ' + embedded)).slice(0, 32);
      lastScan = now;
    }
    // Active players follow scrolling. Pages without a player only need a slow
    // fallback for dynamically inserted embeds that do not emit media events.
    timer = setTimeout(layout, anchors.length ? 120 : 2000);
    let best;
    if (!(fullscreen instanceof HTMLVideoElement)) {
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

  let refreshFrame;
  function refreshVideo() {
    if (!settings.enabled || refreshFrame !== undefined) return;
    refreshFrame = requestAnimationFrame(() => {
      refreshFrame = undefined;
      lastScan = -Infinity;
      layout();
    });
  }
  for (const type of ['loadedmetadata', 'play', 'emptied', 'fullscreenchange', 'visibilitychange']) {
    document.addEventListener(type, refreshVideo, true);
  }
  ipcRenderer.on('video-button-settings', (_event, next) => {
    const changed = settings.enabled !== next.enabled || settings.language !== next.language ||
      settings.youtube !== next.youtube;
    settings = next;
    if (settings.enabled) {
      if (changed || timer === undefined) refreshVideo();
    } else {
      clearTimeout(timer);
      if (refreshFrame !== undefined) cancelAnimationFrame(refreshFrame);
      refreshFrame = timer = selected = undefined;
      anchors = [];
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

    // The IPC limit applies to each batch, not to the lifetime of an infinite-scroll page.
    function installCosmeticFilter() {
      const roots = new Map();
      const seenIds = new Set();
      const seenClasses = new Set();
      const sheets = new Map();
      let styleSize = 0;
      let enabled = false;
      let address;
      let generation = 0;
      let initial = true;
      let timer;
      let overflowTimer;
      let iterator;
      let element;
      let classIndex;

      function stopScanning() {
        observer.disconnect();
        clearTimeout(timer);
        clearTimeout(overflowTimer);
        timer = overflowTimer = iterator = element = undefined;
        roots.clear();
      }

      function reset() {
        stopScanning();
        generation++;
        initial = true;
        address = undefined;
        seenIds.clear();
        seenClasses.clear();
        for (const key of sheets.values()) webFrame.removeInsertedCSS(key);
        sheets.clear();
        styleSize = 0;
      }

      function schedule(delay) {
        if (timer === undefined) timer = setTimeout(flush, delay);
      }

      function collect(value, seen, batch) {
        if (!value || value.length > 64 || seen.has(value)) return;
        if (seen.size >= 4096) seen.delete(seen.values().next().value);
        seen.add(value);
        batch.push(value);
      }

      function flush() {
        timer = undefined;
        if (!enabled || document.visibilityState !== 'visible') return;
        if (address !== location.href) return startScanning();

        const ids = [];
        const classes = [];
        const deadline = performance.now() + 2;
        // Resume both the subtree and long class lists. An attribute change only needs its target.
        let tokens = 768;
        for (let i = 0; i < 384 && performance.now() < deadline; i++) {
          if (!element) {
            if (!iterator) {
              if (!roots.size) break;
              const [root, subtree] = roots.entries().next().value;
              roots.delete(root);
              if (!root.isConnected) continue;
              if (subtree) iterator = document.createNodeIterator(root, NodeFilter.SHOW_ELEMENT);
              else element = root;
            }
            if (iterator) {
              element = iterator.root.isConnected && iterator.nextNode();
              if (!element) {
                iterator = undefined;
                continue;
              }
            }
            classIndex = 0;
            collect(element.id, seenIds, ids);
          }
          const names = element.classList;
          while (classIndex < names.length && classes.length < 256 && tokens > 0) {
            collect(names[classIndex++], seenClasses, classes);
            tokens--;
          }
          if (classIndex >= names.length) element = undefined;
          if (tokens === 0 || classes.length === 256 || ids.length === 256) break;
        }
        if (initial || ids.length || classes.length) {
          ipcRenderer.send('ad-cosmetic-features', generation, ids, classes, initial);
          initial = false;
        }
        if (element || iterator || roots.size) schedule(24);
      }

      const observer = new MutationObserver((changes) => {
        if (!enabled || document.visibilityState !== 'visible' || roots.get(document.documentElement)) return;
        let budget = 256;
        for (const change of changes) {
          if (--budget <= 0 || roots.size >= 128) {
            // Coalesce bursts without restarting an in-progress walk or retaining unbounded nodes.
            if (overflowTimer === undefined) overflowTimer = setTimeout(() => {
              overflowTimer = undefined;
              roots.set(document.documentElement, true);
              schedule(24);
            }, 2500);
            break;
          }
          if (change.type === 'attributes') {
            if (!roots.has(change.target)) roots.set(change.target, false);
          } else if (change.addedNodes.length > 16) {
            roots.set(change.target, true);
          } else {
            for (const node of change.addedNodes) {
              if (node.nodeType === Node.ELEMENT_NODE) roots.set(node, true);
            }
          }
        }
        if (roots.size) schedule(120);
      });

      function startScanning() {
        if (!enabled || document.visibilityState !== 'visible' || !document.documentElement) return;
        if (address !== location.href) {
          reset();
          address = location.href;
        }
        observer.observe(document.documentElement, {
          childList: true, subtree: true, attributes: true, attributeFilter: ['id', 'class'],
        });
        roots.set(document.documentElement, true);
        schedule(120);
      }

      window.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'visible') startScanning();
        else stopScanning();
      });
      ipcRenderer.on('ad-cosmetic-access', (_event, allowed) => {
        if (enabled === allowed && (!allowed || address === location.href)) return;
        enabled = allowed === true;
        if (enabled) startScanning();
        else reset();
      });
      ipcRenderer.on('ad-cosmetic-css', (_event, id, url, styles) => {
        if (!enabled || id !== generation || url !== location.href || url !== address ||
            !styles || sheets.has(styles) || sheets.size >= 128 || styleSize + styles.length > 262144) return;
        sheets.set(styles, webFrame.insertCSS(styles, { cssOrigin: 'user' }));
        styleSize += styles.length;
      });
    }
    installCosmeticFilter();

    if (location.protocol === 'https:' && !location.port &&
        ['www.youtube.com', 'youtube.com', 'm.youtube.com', 'music.youtube.com',
          'www.youtube-nocookie.com', 'youtube-nocookie.com'].includes(location.hostname)) {
      let filtering = false;
      let cosmeticKey;
      const youtubeAdElements = [
        'ytd-display-ad-renderer', 'ytd-in-feed-ad-layout-renderer', 'ytd-ad-slot-renderer',
        'ytd-promoted-sparkles-web-renderer', 'ytd-promoted-video-renderer',
        'ytm-display-ad-renderer', 'ytm-in-feed-ad-layout-renderer', 'ytm-ad-slot-renderer',
        'ytm-promoted-sparkles-web-renderer', 'ytm-promoted-video-renderer', 'ytm-companion-slot',
        '.ytp-ad-overlay-container', '.ytp-ad-image-overlay',
      ];
      function applyYouTubeFilter(enabled) {
        if (filtering === enabled) return;
        filtering = enabled;
        try {
          contextBridge.executeInMainWorld({ func: filterYouTubePlayerAds, args: [enabled] });
        } catch {
          // Keep CSS and the existing Skip control working if the player API changes.
        }
        if (enabled) {
          cosmeticKey = webFrame.insertCSS(youtubeAdElements.join(',') + '{display:none!important}', { cssOrigin: 'user' });
        } else if (cosmeticKey) {
          webFrame.removeInsertedCSS(cosmeticKey);
          cosmeticKey = undefined;
        }
      }
      applyYouTubeFilter(ipcRenderer.sendSync('youtube-ad-filter-access') === true);
      ipcRenderer.on('youtube-ad-filter', (_event, enabled) => applyYouTubeFilter(enabled === true));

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
    onPageFind: (callback) => ipcRenderer.on('page-find', (_event, state) => callback(state)),
    onDownloadProgress: (callback) => ipcRenderer.on('download-progress', (_event, rows) => callback(rows)),
    onState: (callback) => ipcRenderer.on('browser-state', (_event, state) => callback(state)),
    onAddress: (callback) => ipcRenderer.on('focus-address', (_event, fromController) => {
      callback();
      if (fromController) showKeyboard();
    }),
    onChromeFocus: (callback) => ipcRenderer.on('focus-chrome-control', (_event, control) => callback(control)),
    onToggleBookmarkBar: (callback) => ipcRenderer.on('toggle-bookmark-bar', () => callback()),
    onPageFocus: (callback) => ipcRenderer.on('page-focused', () => callback()),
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

    function resetPointer() {
      pointerMode = false;
      incomingPointer = undefined;
      hideCursor();
    }
    window.addEventListener('blur', resetPointer);
    if (chrome && !contextMenu) {
      for (const channel of ['focus-chrome-control', 'focus-panel', 'focus-address']) {
        ipcRenderer.on(channel, resetPointer);
      }
    }
    window.addEventListener('mousemove', (event) => {
      if (!cursor || (event.clientX === Math.round(x) && event.clientY === Math.round(y))) return;
      pointerMode = false;
      hideCursor();
    });

    let frame;
    let discoveryTimer;
    wakeController = () => {
      clearTimeout(discoveryTimer);
      if (frame === undefined) frame = requestAnimationFrame(poll);
    };
    for (const type of ['focus', 'blur', 'gamepadconnected', 'gamepaddisconnected', 'pageshow']) {
      window.addEventListener(type, wakeController);
    }
    document.addEventListener('visibilitychange', wakeController);

    function poll(now) {
      frame = undefined;
      // The first movement after idle must not include time spent asleep.
      const elapsed = now - frameTime;
      const step = elapsed > 40 ? 1000 / 60 : Math.min(32, elapsed);
      frameTime = now;
      const focused = !keyboardVisible && document.visibilityState === 'visible' && document.hasFocus();
      let pad = focused && nativeController;
      if (focused && !pad) {
        const device = Array.from(navigator.getGamepads?.() || []).find((item) => item?.mapping === 'standard');
        if (device) pad = [device.buttons.map((button) => button.pressed), device.axes];
        else discoveryTimer = setTimeout(wakeController, 500);
      }
      if (!pad) {
        previous = null;
        nativePresses.length = 0;
        hideCursor();
        return;
      }
      const [buttons, axes] = pad;
      // SDL reports button edges via IPC. Only continuous movement or a connected
      // browser gamepad needs animation frames between those events.
      if (!nativeController || axes.some((value) => Math.abs(value) >= 0.19) ||
          (!chrome && (buttons[12] || buttons[13] || buttons[14] || buttons[15]))) wakeController();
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

      const scroll = stick(axes[3] || 0);
      // B dismisses browser panels even after the pointer was moved with the stick.
      if (chrome && pointerMode && presses.some(edges => edges[1]) &&
          (document.getElementById('browser-panel')?.hidden === false || document.activeElement?.id === 'address' ||
            document.getElementById('page-find')?.hidden === false)) {
        resetPointer();
        for (const callback of padCallbacks) callback({ cancel: true });
        return;
      }
      if (chrome && (contextMenu || !pointerMode)) {
        if (scroll && !contextMenu && !document.querySelector('dialog[open]')) {
          const panel = document.getElementById('browser-panel');
          const area = panel?.hidden ? document.getElementById('browser-home') : panel;
          if (area) area.scrollTop += scroll * step * 1.7;
        }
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

    wakeController();
  }, { once: true });
}
