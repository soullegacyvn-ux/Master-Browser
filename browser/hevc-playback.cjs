const { constants, accessSync, createReadStream, createWriteStream } = require('node:fs');
const { mkdtemp, open, rm, stat, unlink } = require('node:fs/promises');
const { spawn } = require('node:child_process');
const { randomUUID } = require('node:crypto');
const { tmpdir } = require('node:os');
const path = require('node:path');
const { Readable, Transform } = require('node:stream');
const { pipeline } = require('node:stream/promises');

const scheme = 'master-browser-media';
const channel = 'hevc-playback';
const maxInputBytes = 96 * 1024 * 1024;
const maxOutputBytes = 128 * 1024 * 1024;
const maxDuration = 10 * 60;
const jobTimeout = 90_000;
const maxPlayerCount = 3;
const sandbox = '/usr/bin/bwrap';
const prlimit = '/usr/bin/prlimit';
const ffprobe = '/usr/bin/ffprobe';
const ffmpeg = '/usr/bin/ffmpeg';
const acceptedMediaTypes = new Set(['video/mp4', 'video/x-m4v', 'video/quicktime', 'video/x-matroska',
  'application/mp4', 'application/octet-stream']);

class PlaybackError extends Error {}

function available() {
  if (process.platform !== 'linux') return false;
  try {
    for (const executable of [sandbox, prlimit, ffmpeg, ffprobe]) accessSync(executable, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

function registerHevcScheme(protocol) {
  protocol.registerSchemesAsPrivileged([{ scheme, privileges: { standard: true, secure: true, stream: true } }]);
}

function mediaSource(value, pageURL) {
  if (typeof value !== 'string' || value.length > 8192) return;
  try {
    const address = new URL(value);
    const referrer = new URL(pageURL);
    if (['http:', 'https:'].includes(address.protocol) && address.origin === referrer.origin &&
        !address.username && !address.password) {
      address.hash = '';
      return address;
    }
  } catch {}
}

async function fetchMedia(browserSession, job, address, referrer) {
  const { signal } = job.controller;
  const response = await browserSession.fetch(address.href, {
    credentials: 'include', referrer, redirect: 'error', cache: 'no-store', signal,
  });
  const type = response.headers.get('content-type')?.split(';')[0].trim().toLowerCase();
  if (response.status !== 200 || !response.body || (type && !acceptedMediaTypes.has(type))) {
    await response.body?.cancel();
    throw new PlaybackError('This video source is unavailable for compatible playback.');
  }
  if (Number(response.headers.get('content-length')) > maxInputBytes) {
    await response.body.cancel();
    throw new PlaybackError('This video exceeds the 96 MB playback limit.');
  }
  let received = 0;
  const limit = new Transform({
    transform(chunk, _encoding, callback) {
      received += chunk.length;
      if (received > maxInputBytes) callback(new PlaybackError('This video exceeds the 96 MB playback limit.'));
      else callback(null, chunk);
    },
  });
  await pipeline(Readable.fromWeb(response.body), limit, createWriteStream(job.input, { flags: 'wx', mode: 0o600 }), { signal });
}

function runMediaTool(job, executable, args, output = false) {
  const bindings = ['--ro-bind', job.input, '/media/input'];
  if (output) bindings.push('--bind', job.output, '/media/output');
  return new Promise((resolve, reject) => {
    const child = spawn(prlimit, [
      '--as=2147483648', `--fsize=${maxOutputBytes}`, '--', sandbox,
      '--unshare-all', '--die-with-parent', '--new-session', '--clearenv',
      '--ro-bind', '/usr', '/usr', '--symlink', 'usr/lib64', '/lib64', '--symlink', 'usr/lib', '/lib',
      '--ro-bind-try', '/etc/ld.so.cache', '/etc/ld.so.cache', '--proc', '/proc', '--dev', '/dev',
      '--tmpfs', '/tmp', '--dir', '/media', '--chdir', '/media', '--setenv', 'HOME', '/tmp',
      ...bindings, '--', executable, ...args,
    ], {
      env: {}, stdio: ['ignore', 'pipe', 'ignore'], signal: job.controller.signal, killSignal: 'SIGKILL',
    });
    let failure;
    let response = '';
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (data) => {
      if (response.length < 65_536) response += data;
    });
    child.on('error', (error) => { failure = error; });
    child.once('close', (code) => {
      if (!failure && code === 0) resolve(response);
      else reject(failure || new PlaybackError('Compatible playback could not prepare this video.'));
    });
  });
}

async function transcode(job) {
  const input = ['-max_alloc', '134217728', '-protocol_whitelist', 'file,pipe',
    '-format_whitelist', 'mov,matroska', '-i', '/media/input'];
  const probe = JSON.parse(await runMediaTool(job, ffprobe, [
    '-v', 'error', ...input, '-read_intervals', '%+#8', '-show_packets',
    '-show_entries', 'packet=stream_index:packet_side_data=side_data_type:' +
      'stream=index,codec_type,codec_name,codec_tag_string,width,height:format=duration', '-of', 'json',
  ]));
  const video = probe.streams?.find((stream) => stream.codec_type === 'video');
  const encrypted = probe.packets?.some((packet) => packet.side_data_list?.some((data) => /encrypt/i.test(data.side_data_type)));
  if (video?.codec_name !== 'hevc' || encrypted || video.codec_tag_string === 'encv') {
    throw new PlaybackError('Compatible playback requires a clear HEVC video.');
  }
  const duration = Number(probe.format?.duration);
  if (!Number.isFinite(duration) || duration <= 0 || duration > maxDuration ||
      !(video.width > 0 && video.height > 0) || video.width > 4096 || video.height > 4096 ||
      video.width * video.height > 4096 * 2160) {
    throw new PlaybackError('This video exceeds the 10 minute or 4K playback limit.');
  }
  const output = await open(job.output, 'wx', 0o600);
  await output.close();
  await runMediaTool(job, ffmpeg, [
    '-hide_banner', '-loglevel', 'error', '-nostdin', '-y', '-threads', '2', '-filter_threads', '1',
    ...input, '-map', `0:${video.index}`, '-map', '0:a:0?', '-dn', '-sn', '-map_metadata', '-1',
    '-map_chapters', '-1', '-c:v', 'libx264', '-threads:v', '2', '-preset', 'ultrafast', '-crf', '24',
    '-vf', "scale=w='min(iw,1920)':h='min(ih,1080)':force_original_aspect_ratio=decrease:force_divisible_by=2",
    '-pix_fmt', 'yuv420p', '-maxrate', '2400k', '-bufsize', '4800k', '-c:a', 'aac', '-b:a', '128k',
    '-ac', '2', '-movflags', '+faststart', '-f', 'mp4', '/media/output',
  ], true);
  const result = await stat(job.output);
  if (result.size === 0 || result.size >= maxOutputBytes) throw new PlaybackError('This video exceeds the compatibility limit.');
  job.size = result.size;
  await unlink(job.input);
}

function videoResponse(request, job) {
  if (!job?.size || request.initiatorOrigin !== job.origin || !['GET', 'HEAD'].includes(request.method) ||
      job.controller.signal.aborted) return new Response(null, { status: 404 });
  const headers = {
    'accept-ranges': 'bytes', 'cache-control': 'no-store', 'content-type': 'video/mp4',
    'content-security-policy': "default-src 'none'; sandbox", 'x-content-type-options': 'nosniff',
  };
  const range = request.headers.get('range');
  let start = 0;
  let end = job.size - 1;
  if (range) {
    const bounds = /^bytes=(\d*)-(\d*)$/i.exec(range);
    if (bounds?.[1]) {
      start = Number(bounds[1]);
      if (bounds[2]) end = Math.min(end, Number(bounds[2]));
    } else if (bounds?.[2]) {
      start = Math.max(0, job.size - Number(bounds[2]));
    }
    if (!bounds || (!bounds[1] && !bounds[2]) || !Number.isSafeInteger(start) || start > end) {
      return new Response(null, { status: 416, headers: { 'content-range': `bytes */${job.size}` } });
    }
    headers['content-range'] = `bytes ${start}-${end}/${job.size}`;
  }
  headers['content-length'] = String(end - start + 1);
  const stream = request.method === 'GET'
    ? Readable.toWeb(createReadStream(job.output, { start, end, signal: job.controller.signal }))
    : null;
  return new Response(stream, { status: range ? 206 : 200, headers });
}

function createHevcPlayback(ipcMain, isActive) {
  if (!available()) return { install() {}, track() {}, dispose() {} };
  const jobs = new Map();
  const sessions = new WeakMap();
  const tracked = new WeakSet();
  let preparing;

  function cancel(contents) {
    const job = jobs.get(contents);
    if (!job) return;
    jobs.delete(contents);
    sessions.get(job.session)?.delete(job.token);
    job.controller.abort();
    if (!job.pending && job.directory) void rm(job.directory, { recursive: true, force: true }).catch(() => {});
  }

  ipcMain.handle(channel, async (event, source) => {
    const contents = event.sender;
    const frame = event.senderFrame;
    const session = contents.session;
    if (!frame || frame !== contents.mainFrame || !tracked.has(contents) || !isActive(contents) || !sessions.has(session)) {
      return { error: 'Select the video tab to start compatible playback.' };
    }
    const address = mediaSource(source, frame.url);
    if (!address) return { error: 'Compatible playback needs a direct video from this site.' };
    if (preparing) return { error: 'Another video is being prepared. Try again in a moment.' };
    if (!jobs.has(contents) && jobs.size >= maxPlayerCount) {
      return { error: 'Close a tab with compatible playback to prepare another video.' };
    }
    cancel(contents);
    const job = {
      token: randomUUID(), session, origin: address.origin, controller: new AbortController(), pending: true,
    };
    jobs.set(contents, job);
    preparing = job;
    const timer = setTimeout(() => job.controller.abort(), jobTimeout);
    timer.unref();
    try {
      job.directory = await mkdtemp(path.join(tmpdir(), 'master-browser-hevc-'));
      job.input = path.join(job.directory, 'input');
      job.output = path.join(job.directory, 'compatible.mp4');
      await fetchMedia(session, job, address, frame.url);
      await transcode(job);
      job.controller.signal.throwIfAborted();
      sessions.get(session).set(job.token, job);
      return { url: `${scheme}://play/${job.token}.mp4` };
    } catch (error) {
      if (jobs.get(contents) === job) cancel(contents);
      return { error: error instanceof PlaybackError ? error.message : 'Compatible playback could not prepare this video.' };
    } finally {
      clearTimeout(timer);
      preparing = undefined;
      job.pending = false;
      if (job.controller.signal.aborted && job.directory) await rm(job.directory, { recursive: true, force: true }).catch(() => {});
    }
  });

  return {
    install(browserSession) {
      if (sessions.has(browserSession)) return;
      const tokens = new Map();
      sessions.set(browserSession, tokens);
      browserSession.protocol.handle(scheme, (request) => {
        const match = /^master-browser-media:\/\/play\/([0-9a-f-]{36})\.mp4$/.exec(request.url);
        return videoResponse(request, match && tokens.get(match[1]));
      });
      browserSession.registerPreloadScript({ type: 'frame', filePath: path.join(__dirname, 'hevc-preload.cjs') });
    },
    track(contents) {
      tracked.add(contents);
      contents.on('did-start-navigation', (navigation) => {
        if (navigation.isMainFrame && !navigation.isSameDocument) cancel(contents);
      });
      contents.on('render-process-gone', () => cancel(contents));
      contents.once('destroyed', () => cancel(contents));
    },
    dispose() {
      for (const contents of jobs.keys()) cancel(contents);
    },
  };
}

module.exports = { createHevcPlayback, registerHevcScheme };
