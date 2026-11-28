const { webURL } = require('./address.cjs');
const { youtubeVideoURL } = require('./youtube-video.cjs');

function scanDocument() {
  const results = [];
  const streaming = /\.(?:m3u8|mpd|m4s|ts)(?:$|[?#])/i;
  const file = /\.(?:mp4|webm|mov|m4v|ogv|mkv)(?:$|[?#])/i;
  function add(value, label, playing = false, preferred = false) {
    if (!value || streaming.test(value)) return;
    let url;
    try { url = new URL(value, document.baseURI); } catch { return; }
    if (url.protocol === 'https:' || url.protocol === 'http:') {
      results.push({ url: url.href, label: label || '', playing, preferred });
    }
  }
  for (const video of Array.from(document.querySelectorAll('video')).slice(0, 20)) {
    if (video.mediaKeys || video.srcObject) continue;
    const label = video.getAttribute('title') || video.getAttribute('aria-label');
    add(video.currentSrc || video.getAttribute('src'), label, !video.paused && !video.ended, true);
    for (const source of Array.from(video.querySelectorAll('source[src]')).slice(0, 8)) {
      if (!/(?:mpegurl|dash\+xml)/i.test(source.type)) add(source.src, label);
    }
  }
  for (const link of Array.from(document.querySelectorAll('a[href]')).slice(0, 300)) {
    if (file.test(link.href)) add(link.href, link.textContent?.trim());
  }
  return results.slice(0, 30);
}

async function findVideoSources(contents) {
  const frames = contents.mainFrame.framesInSubtree.slice(0, 20).flatMap((frame) => {
    try { return [{ frame, url: frame.url }]; } catch { return []; }
  });
  let timeout;
  const deadline = new Promise((resolve) => { timeout = setTimeout(() => resolve([]), 2500); });
  try {
    const results = await Promise.all(frames.map(async ({ frame }) => {
      try { return await Promise.race([frame.executeJavaScript('(' + scanDocument + ')()'), deadline]); }
      catch { return []; }
    }));
    const found = new Map();
    for (let index = 0; index < frames.length; index++) {
      const result = results[index];
      const youtube = youtubeVideoURL(frames[index].url);
      if (youtube) {
        found.set(youtube, { url: youtube, name: 'YouTube · ' + new URL(youtube).searchParams.get('v'),
          preferred: index === 0, playing: false, kind: 'youtube' });
      }
      if (!Array.isArray(result)) continue;
      for (const source of result.slice(0, 30)) {
        const url = typeof source?.url === 'string' && source.url.length <= 32_768 ? webURL(source.url) : null;
        if (!url || found.size >= 30 || /\.(?:m3u8|mpd|m4s|ts)$/i.test(new URL(url).pathname)) continue;
        const path = new URL(url).pathname.split('/').filter(Boolean).at(-1);
        let name = path;
        try { name = decodeURIComponent(path || ''); } catch {}
        const label = typeof source.label === 'string' ? source.label.trim().slice(0, 160) : '';
        if (!found.has(url) || source.preferred === true) {
          found.set(url, { url, name: label || (name || new URL(url).hostname).slice(0, 160), playing: source.playing === true, preferred: source.preferred === true });
        }
      }
    }
    return [...found.values()];
  } finally {
    clearTimeout(timeout);
  }
}

module.exports = { findVideoSources };
