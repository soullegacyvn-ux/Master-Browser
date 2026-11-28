const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { createInterface } = require('node:readline');

const hosts = new Set(['youtube.com', 'www.youtube.com', 'm.youtube.com', 'music.youtube.com',
  'youtu.be', 'youtube-nocookie.com', 'www.youtube-nocookie.com']);

function youtubeVideoURL(value) {
  let url;
  try { url = new URL(value); } catch { return null; }
  if (url.protocol !== 'https:' || !hosts.has(url.hostname) || url.username || url.password || url.port) return null;
  const [, section, child, ...rest] = url.pathname.replace(/\/+$/, '').split('/');
  let id;
  if (url.hostname === 'youtu.be' && !child) id = section;
  else if (section === 'watch' && !child) id = url.searchParams.get('v');
  else if (['shorts', 'live', 'embed'].includes(section) && !rest.length) id = child;
  return /^[a-zA-Z0-9_-]{11}$/.test(id || '') ? 'https://www.youtube.com/watch?v=' + id : null;
}

function executable(name, configured) {
  const candidates = [configured, ...(process.env.PATH || '').split(path.delimiter).filter(Boolean)
    .map((folder) => path.join(folder, name))];
  for (const candidate of candidates) {
    if (!candidate || !path.isAbsolute(candidate)) continue;
    try {
      fs.accessSync(candidate, fs.constants.X_OK);
      if (fs.statSync(candidate).isFile()) return candidate;
    } catch {}
  }
  return null;
}

function createYouTubeDownloader() {
  const binary = executable('yt-dlp', process.env.DECK_BROWSER_YTDLP);
  const runtime = executable('node', process.env.DECK_BROWSER_NODE);
  const ffmpeg = executable('ffmpeg');
  return {
    available: !!binary,
    start(url, directory, onProgress) {
      const canonical = youtubeVideoURL(url);
      if (!binary || !canonical) return null;
      const args = [
        '--ignore-config', '--no-plugin-dirs', '--no-playlist', '--no-allow-unplayable-formats',
        '--no-overwrites', '--no-colors', '--newline', '--progress', '--socket-timeout', '15',
        '--match-filter', '!is_live',
        '--format', ffmpeg
          ? 'bv*[height<=1080][ext=mp4]+ba[ext=m4a]/b[height<=1080][ext=mp4]/b[height<=1080]/b'
          : 'b[height<=1080][ext=mp4]/b[height<=1080]/b',
        '--output', path.join(directory, '%(title).120B [%(id)s].%(ext)s'),
        '--progress-template', 'download:DB_PROGRESS:%(progress)j',
        '--print', 'after_move:DB_FILE:%(filepath)j',
      ];
      if (runtime) args.push('--js-runtimes', 'node:' + runtime);
      if (ffmpeg) args.push('--ffmpeg-location', ffmpeg, '--merge-output-format', 'mp4');
      const child = spawn(binary, [...args, '--', canonical], {
        detached: process.platform === 'linux', stdio: ['ignore', 'pipe', 'pipe'],
      });
      let output;
      let lastError = '';
      let stopped = false;
      let killTimer;
      const lines = createInterface({ input: child.stdout });
      lines.on('line', (line) => {
        try {
          if (line.startsWith('DB_FILE:')) output = JSON.parse(line.slice('DB_FILE:'.length));
          if (line.startsWith('DB_PROGRESS:')) {
            const progress = JSON.parse(line.slice('DB_PROGRESS:'.length));
            onProgress(progress.downloaded_bytes, progress.total_bytes ?? progress.total_bytes_estimate);
          }
        } catch {}
      });
      child.stderr.on('data', (chunk) => { lastError = (lastError + chunk.toString()).slice(-1600); });

      const completed = new Promise((resolve, reject) => {
        child.on('error', reject);
        child.on('close', (code) => {
          clearTimeout(killTimer);
          if (!stopped && code === 0 && typeof output === 'string') resolve(output);
          else {
            const reason = /sign in|log in|not a bot|HTTP Error (?:403|429)/i.test(lastError)
              ? 'video-access' : 'video-error';
            reject(new Error(reason));
          }
        });
      });
      function signal(name) {
        if (!child.pid) return;
        try {
          if (process.platform === 'linux') process.kill(-child.pid, name);
          else child.kill(name);
        } catch {}
      }
      return {
        completed,
        cancel() {
          stopped = true;
          signal('SIGTERM');
          killTimer = setTimeout(() => signal('SIGKILL'), 1500);
          killTimer.unref();
        },
      };
    },
  };
}

module.exports = { youtubeVideoURL, createYouTubeDownloader };
