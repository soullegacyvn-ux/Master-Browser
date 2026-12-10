const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { createInterface } = require('node:readline');
const { createHash } = require('node:crypto');

const hosts = new Set(['youtube.com', 'www.youtube.com', 'm.youtube.com', 'music.youtube.com',
  'youtu.be', 'youtube-nocookie.com', 'www.youtube-nocookie.com']);
const helper = {
  version: '2026.11.23',
  size: 3_073_120,
  sha256: 'e8665ed64d6b9172773e812f891fb707a0cb1ee8d9ef4fc1acb00cabee4c5256',
};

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

async function prepareHelper(directory, fetch) {
  const binary = path.join(directory, 'yt-dlp-' + helper.version);
  const matches = (bytes) => bytes.length === helper.size &&
    createHash('sha256').update(bytes).digest('hex') === helper.sha256;
  try {
    if (fs.lstatSync(binary).isFile() && fs.statSync(binary).size === helper.size &&
        matches(fs.readFileSync(binary))) return binary;
  } catch {}
  const response = await fetch(`https://github.com/yt-dlp/yt-dlp/releases/download/${helper.version}/yt-dlp`, {
    credentials: 'omit', signal: AbortSignal.timeout(30_000),
  });
  const url = new URL(response.url);
  if (!response.ok || !response.body || url.protocol !== 'https:' ||
      !['github.com', 'release-assets.githubusercontent.com'].includes(url.hostname)) throw new Error();
  const chunks = [];
  let size = 0;
  for await (const chunk of response.body) {
    size += chunk.length;
    if (size > helper.size) throw new Error();
    chunks.push(chunk);
  }
  const bytes = Buffer.concat(chunks, size);
  if (!matches(bytes)) throw new Error();
  fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
  const staging = fs.mkdtempSync(path.join(directory, '.yt-dlp-'));
  try {
    const temporary = path.join(staging, 'yt-dlp');
    fs.writeFileSync(temporary, bytes, { mode: 0o700 });
    fs.renameSync(temporary, binary);
    return binary;
  } finally {
    fs.rmSync(staging, { recursive: true, force: true });
  }
}

function createYouTubeDownloader({ directory, fetch, electron } = {}) {
  const configured = process.env.DECK_BROWSER_YTDLP;
  const runtime = process.env.DECK_BROWSER_NODE || (electron ? path.join(__dirname, 'youtube-node.sh') : executable('node'));
  const ffmpeg = executable('ffmpeg');
  let setup;
  function getBinary() {
    const local = executable('yt-dlp', configured);
    if (local) return Promise.resolve(local);
    if (!directory || !fetch || !executable('python3')) return Promise.reject(new Error('video-setup-error'));
    setup ??= prepareHelper(directory, fetch).catch(() => {
      setup = undefined;
      throw new Error('video-setup-error');
    });
    return setup;
  }
  return {
    start(url, directory, onProgress, rateLimit) {
      const canonical = youtubeVideoURL(url);
      if (!canonical) return null;
      let stopped = false;
      let child;
      let killTimer;
      const completed = getBinary().then((binary) => {
        if (stopped) throw new Error('cancelled');
        const transfer = run(binary);
        child = transfer.child;
        return transfer.completed;
      });
      function signal(name) {
        if (!child?.pid) return;
        try {
          if (process.platform === 'linux') process.kill(-child.pid, name);
          else child.kill(name);
        } catch {}
      }
      return {
        completed,
        cancel() {
          stopped = true;
          if (!child) return;
          signal('SIGTERM');
          killTimer = setTimeout(() => signal('SIGKILL'), 1500);
          killTimer.unref();
        },
      };

      function run(binary) {
        const args = [
          '--ignore-config', '--no-plugin-dirs', '--no-playlist', '--no-allow-unplayable-formats',
          '--no-overwrites', '--no-colors', '--newline', '--progress', '--no-simulate', '--socket-timeout', '15',
          '--no-remote-components', '--match-filter', '!is_live',
          '--format', ffmpeg
            ? 'bv*[height<=1080][ext=mp4]+ba[ext=m4a]/b[height<=1080][ext=mp4]/b[height<=1080]/b'
            : 'b[height<=1080][ext=mp4]/b[height<=1080]/b',
          '--output', path.join(directory, '%(title).120B [%(id)s].%(ext)s'),
          '--progress-template', 'download:DB_PROGRESS:%(progress)j',
          '--print', 'after_move:DB_FILE:%(filepath)j',
        ];
        if (runtime) args.push('--js-runtimes', 'node:' + runtime);
        if (ffmpeg) args.push('--ffmpeg-location', ffmpeg, '--merge-output-format', 'mp4');
        if (rateLimit) args.push('--limit-rate', String(rateLimit));
        const child = spawn(binary, [...args, '--', canonical], {
          detached: process.platform === 'linux', stdio: ['ignore', 'pipe', 'pipe'],
          env: electron ? { ...process.env, DECK_BROWSER_ELECTRON_RUNTIME: electron } : process.env,
        });
        let output;
        let lastError = '';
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
        child.stderr.on('data', (chunk) => { lastError = (lastError + chunk.toString()).slice(-4000); });
        const completed = new Promise((resolve, reject) => {
          child.on('error', () => reject(new Error('video-setup-error')));
          child.on('close', (code) => {
            clearTimeout(killTimer);
            if (!stopped && code === 0 && typeof output === 'string') resolve(output);
            else {
              const reason = /sign in|log in|not a bot|HTTP Error (?:403|429)/i.test(lastError) ? 'video-access'
                : /does not pass filter|requested format is not available|drm.protected|live event/i.test(lastError)
                  ? 'video-unavailable' : 'video-error';
              reject(new Error(reason));
            }
          });
        });
        return { child, completed };
      }
    },
  };
}

module.exports = { youtubeVideoURL, createYouTubeDownloader };
