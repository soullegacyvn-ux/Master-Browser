const { ipcRenderer } = require('electron');

if (process.isMainFrame && ['http:', 'https:'].includes(location.protocol)) {
  const encrypted = new WeakSet();
  const playbackFailures = new WeakMap();
  const playbackFailureMessage = 'Compatible video could not play on this page';
  const mediaType = /\b(?:hvc1|hev1|hevc|h265)\b/i;
  const mediaPath = /\.(?:mp4|m4v|mov|mkv)$/i;
  let control;
  let button;
  let selected;
  let frame;
  let pending;
  let scanQueued = false;
  const resize = new ResizeObserver(positionSoon);

  function directSource(video) {
    if (video.mediaKeys || video.srcObject || encrypted.has(video)) return;
    if (video.currentSrc && !/^https?:/i.test(video.currentSrc)) return;
    const sources = Array.from(video.querySelectorAll('source[src]'), (source) => [source.src, source.type]);
    if (video.currentSrc || video.getAttribute('src')) sources.unshift([video.currentSrc || video.src, '']);
    for (const [source, type] of sources) {
      try {
        const address = new URL(source);
        if (address.origin === location.origin && !address.username && !address.password &&
            (mediaType.test(type) || mediaPath.test(address.pathname))) return address.href;
      } catch {}
    }
  }

  function broken(video) {
    return [3, 4].includes(video.error?.code) || (video.networkState === HTMLMediaElement.NETWORK_NO_SOURCE &&
      !video.currentSrc && video.readyState === HTMLMediaElement.HAVE_NOTHING);
  }

  function bounds(video) {
    const rect = video.getBoundingClientRect();
    const x = Math.max(0, rect.left);
    const y = Math.max(0, rect.top);
    const right = Math.min(rect.right, innerWidth);
    const bottom = Math.min(rect.bottom, innerHeight);
    if (right - x >= 150 && bottom - y >= 52) return { x, y, right, bottom };
  }

  function positionSoon() {
    if (frame || !control) return;
    frame = requestAnimationFrame(() => {
      frame = undefined;
      if (!control) return;
      const rect = selected?.video.isConnected && bounds(selected.video);
      control.style.display = rect ? 'block' : 'none';
      if (!rect) return;
      control.style.maxWidth = `${Math.max(100, rect.right - rect.x - 16)}px`;
      control.style.left = `${(rect.x + rect.right) / 2}px`;
      control.style.top = `${(rect.y + rect.bottom) / 2}px`;
    });
  }

  function dismiss() {
    resize.disconnect();
    control?.remove();
    control = button = selected = undefined;
  }

  function makeControl() {
    control = document.createElement('master-browser-media-control');
    for (const [name, value] of Object.entries({
      position: 'fixed', display: 'none', transform: 'translate(-50%, -50%)', 'z-index': '2147483646',
      margin: '0', padding: '0', border: '0',
    })) control.style.setProperty(name, value);
    const root = control.attachShadow({ mode: 'closed' });
    const styles = new CSSStyleSheet();
    styles.replaceSync(`
      button {
        min-height: 48px; max-width: 100%; border: 1px solid #676767; border-radius: 8px;
        padding: 6px 15px; background: #242424; color: #fff; cursor: pointer;
        font: 600 16px system-ui, sans-serif; text-align: center;
      }
      button:focus-visible { outline: 2px solid white; outline-offset: 2px; }
      button:disabled { cursor: wait; }
    `);
    root.adoptedStyleSheets = [styles];
    button = document.createElement('button');
    button.type = 'button';
    button.disabled = playbackFailures.get(selected.video) === selected.source;
    button.textContent = button.disabled ? playbackFailureMessage : 'Play compatible video';
    button.addEventListener('click', play);
    root.append(button);
    (document.body || document.documentElement).append(control);
  }

  function loadCompatible(video, url) {
    const attributes = ['src', 'crossorigin', 'preload'];
    const original = new Map(attributes.map((name) => [name, video.getAttribute(name)]));
    const events = new AbortController();
    const options = { signal: events.signal };
    return new Promise((resolve) => {
      const timer = setTimeout(() => finish(false), 10_000);
      function restore(name) {
        const value = original.get(name);
        if (value === null) video.removeAttribute(name);
        else video.setAttribute(name, value);
      }
      function finish(loaded) {
        clearTimeout(timer);
        events.abort();
        const stillCompatible = video.getAttribute('src') === url;
        if (video.getAttribute('preload') === 'auto') restore('preload');
        if (!loaded || !stillCompatible) {
          if (!video.hasAttribute('crossorigin')) restore('crossorigin');
          if (stillCompatible) restore('src');
        }
        resolve(stillCompatible ? loaded : undefined);
      }
      video.addEventListener('loadeddata', () => {
        if (video.currentSrc === url) finish(true);
      }, options);
      video.addEventListener('error', () => finish(false), options);
      // Keep the page's media policy in effect and restore the video if it rejects our source.
      video.removeAttribute('crossorigin');
      video.preload = 'auto';
      video.src = url;
    });
  }

  async function play(event) {
    if (!event.isTrusted || pending || document.visibilityState !== 'visible' || !selected) return;
    const { video, source } = selected;
    if (!video.isConnected || !broken(video) || directSource(video) !== source) return;
    pending = video;
    button.textContent = 'Preparing video…';
    button.disabled = true;
    let result;
    try { result = await ipcRenderer.invoke('hevc-playback', source); } catch {}
    if (!video.isConnected || !broken(video) || directSource(video) !== source || selected?.video !== video) {
      pending = undefined;
      scanSoon();
      return;
    }
    if (!result?.url) {
      pending = undefined;
      button.textContent = result?.error || 'Compatible playback failed. Try again';
      button.disabled = false;
      return;
    }
    button.textContent = 'Loading compatible video…';
    const loaded = await loadCompatible(video, result.url);
    pending = undefined;
    if (loaded !== true) {
      if (loaded === false) {
        playbackFailures.set(video, source);
        button.textContent = playbackFailureMessage;
      } else dismiss();
      scanSoon();
      return;
    }
    dismiss();
    video.controls = true;
    if (!document.hidden) void video.play().catch(() => {});
  }

  function scanSoon() {
    if (scanQueued) return;
    scanQueued = true;
    setTimeout(() => {
      scanQueued = false;
      if (pending) return;
      let replacement;
      let largestArea = 0;
      for (const video of document.querySelectorAll('video')) {
        if (!broken(video)) continue;
        const rect = bounds(video);
        const source = rect && directSource(video);
        if (!source) continue;
        const area = (rect.right - rect.x) * (rect.bottom - rect.y);
        if (area > largestArea) {
          largestArea = area;
          replacement = { video, source };
        }
      }
      if (!replacement) return dismiss();
      if (selected?.video !== replacement.video || selected.source !== replacement.source) {
        dismiss();
        selected = replacement;
        makeControl();
        resize.observe(replacement.video);
      }
      positionSoon();
    }, 0);
  }

  window.addEventListener('encrypted', (event) => {
    if (event.target instanceof HTMLVideoElement) {
      encrypted.add(event.target);
      scanSoon();
    }
  }, true);
  for (const type of ['error', 'loadeddata', 'emptied']) {
    window.addEventListener(type, (event) => {
      if (event.target instanceof HTMLVideoElement || event.target instanceof HTMLSourceElement) scanSoon();
    }, true);
  }
  window.addEventListener('scroll', positionSoon, { capture: true, passive: true });
  window.addEventListener('resize', positionSoon, { passive: true });
  window.addEventListener('DOMContentLoaded', scanSoon, { once: true });
}
